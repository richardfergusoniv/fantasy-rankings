import { beforeEach, describe, expect, it, vi } from "vitest";
import { AI_GATEWAY_BASE_URL, GATEWAY_PRIMARY_MODEL } from "./chat-config.js";
import {
  callAiGatewayChat,
  callChatModel,
  ChatAgentTimeoutError,
  ChatProviderError,
  maskChatLogText,
  shouldRetry,
  summarizeChatErrorBody,
  type ChatFetch,
} from "./chat-provider.js";

function okResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const GATEWAY_KEY = "test-gateway-key";

describe("callAiGatewayChat", () => {
  it("posts to the gateway completions endpoint and returns the parsed response", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    let seenAuth = "";
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      seenUrl = String(url);
      seenBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenAuth = (init?.headers as Record<string, string>).Authorization ?? "";
      return okResponse("Gateway answer.");
    }) as unknown as ChatFetch;

    const result = await callAiGatewayChat({
      apiKey: GATEWAY_KEY,
      body: {
        model: GATEWAY_PRIMARY_MODEL,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        temperature: 0.2,
      },
      fetchImpl,
    });

    expect(seenUrl).toBe(`${AI_GATEWAY_BASE_URL}/chat/completions`);
    expect(seenAuth).toBe(`Bearer ${GATEWAY_KEY}`);
    expect(seenBody.model).toBe(GATEWAY_PRIMARY_MODEL);
    // No provider routing params and no explicit tool_choice.
    expect(seenBody).not.toHaveProperty("provider");
    expect(seenBody).not.toHaveProperty("tool_choice");
    expect(result.choices[0]?.message.content).toBe("Gateway answer.");
  });

  it("throws ChatProviderError with status and model on an HTTP failure", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("monthly cap reached", { status: 403 }),
    ) as unknown as ChatFetch;
    await expect(
      callAiGatewayChat({
        apiKey: GATEWAY_KEY,
        body: { model: GATEWAY_PRIMARY_MODEL, messages: [{ role: "user", content: "Hi" }] },
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "ChatProviderError", status: 403, model: GATEWAY_PRIMARY_MODEL });
  });

  it("throws a 502 ChatProviderError when the gateway returns no choices", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    ) as unknown as ChatFetch;
    await expect(
      callAiGatewayChat({
        apiKey: GATEWAY_KEY,
        body: { model: GATEWAY_PRIMARY_MODEL, messages: [{ role: "user", content: "Hi" }] },
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(ChatProviderError);
  });

  it("maps aborted response body reads to ChatAgentTimeoutError", async () => {
    const abortErr = new Error("aborted");
    abortErr.name = "AbortError";
    await expect(
      callAiGatewayChat({
        apiKey: GATEWAY_KEY,
        body: {
          model: GATEWAY_PRIMARY_MODEL,
          messages: [{ role: "user", content: "hi" }],
        },
        fetchImpl: async () =>
          ({
            ok: true,
            status: 200,
            text: async () => {
              throw abortErr;
            },
          }) as unknown as Response,
      }),
    ).rejects.toBeInstanceOf(ChatAgentTimeoutError);
  });
});

describe("callChatModel", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("returns the gateway response and reports the gateway model id", async () => {
    const fetchImpl = vi.fn(async () => okResponse("Gateway answer.")) as unknown as ChatFetch;
    const result = await callChatModel({
      apiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
    });
    expect(result.model).toBe(GATEWAY_PRIMARY_MODEL);
    expect(result.response.choices[0]?.message.content).toBe("Gateway answer.");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reports an overridden gateway model id", async () => {
    const fetchImpl = vi.fn(async () => okResponse("Gateway answer.")) as unknown as ChatFetch;
    const result = await callChatModel({
      apiKey: GATEWAY_KEY,
      model: "deepseek/deepseek-v4.1-flash-1214",
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
    });
    expect(result.model).toBe("deepseek/deepseek-v4.1-flash-1214");
  });

  it.each([429, 500, 503])("retries once on a transient gateway %s and then answers", async (status) => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      return calls === 1 ? new Response("transient", { status }) : okResponse("Recovered.");
    }) as unknown as ChatFetch;
    const result = await callChatModel({
      apiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
    });
    expect(result.response.choices[0]?.message.content).toBe("Recovered.");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("surfaces the gateway error when the retry also fails", async () => {
    const fetchImpl = vi.fn(async () => new Response("window cap", { status: 429 })) as unknown as ChatFetch;
    await expect(
      callChatModel({
        apiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "ChatProviderError", status: 429, model: GATEWAY_PRIMARY_MODEL });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 402, 403, 404])("does not retry a non-transient gateway %s", async (status) => {
    const fetchImpl = vi.fn(async () => new Response("denied", { status })) as unknown as ChatFetch;
    await expect(
      callChatModel({
        apiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "ChatProviderError", status, model: GATEWAY_PRIMARY_MODEL });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries once after an attempt timeout, then reports a 504 upstream error", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted", "AbortError")),
        );
      }),
    ) as unknown as ChatFetch;
    await expect(
      callChatModel({
        apiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
        attemptTimeoutMs: 20,
      }),
    ).rejects.toMatchObject({ name: "ChatProviderError", status: 504 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("never retries when the caller's deadline aborts the call", async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("The operation was aborted", "AbortError")),
        );
      }),
    ) as unknown as ChatFetch;
    const pending = callChatModel({
      apiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
      signal: controller.signal,
      attemptTimeoutMs: 60_000,
    });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ChatAgentTimeoutError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("error body helpers", () => {
  it("retries only 429 and 5xx", () => {
    expect(shouldRetry(429)).toBe(true);
    expect(shouldRetry(500)).toBe(true);
    expect(shouldRetry(503)).toBe(true);
    expect(shouldRetry(401)).toBe(false);
    expect(shouldRetry(402)).toBe(false);
    expect(shouldRetry(403)).toBe(false);
    expect(shouldRetry(404)).toBe(false);
    expect(shouldRetry(400)).toBe(false);
  });

  it("masks key-like tokens in log text", () => {
    expect(maskChatLogText("denied for sk-or-v1-abcDEF123_key")).toBe(
      "denied for sk-or-***",
    );
    expect(maskChatLogText("Authorization: Bearer sk-or-v1-abc")).toBe(
      "Authorization: Bearer ***",
    );
    expect(maskChatLogText("Authorization: Bearer: abc.def")).toBe("Authorization: Bearer ***");
    // Other provider keys an upstream may echo back.
    expect(maskChatLogText("api_key: sk-proj-AbC123xyz789")).toBe("api_key: sk-***");
  });

  it("keeps diagnostic fields and drops prompt text echoed by a guardrail", () => {
    const body = JSON.stringify({
      error: {
        code: 403,
        message: "Input was flagged",
        metadata: { reasons: ["quotes: the user's private prompt"], flagged_input: "the user's private prompt", provider_name: "DeepSeek" },
      },
    });
    const summary = summarizeChatErrorBody(body);
    expect(summary).toContain("Input was flagged");
    expect(summary).toContain('"reasonCount":1');
    expect(summary).toContain("DeepSeek");
    expect(summary).not.toContain("private prompt");
  });

  it("reports a non-JSON body by length only and masks keys in messages", () => {
    expect(summarizeChatErrorBody("<html>prompt text</html>")).toBe("non-JSON body (24 chars)");
    expect(summarizeChatErrorBody(JSON.stringify({ error: { message: "bad key sk-or-v1-abc123" } })))
      .toContain("sk-or-***");
  });
});
