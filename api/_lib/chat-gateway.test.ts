import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AI_GATEWAY_BASE_URL,
  DEFAULT_OPENROUTER_MODEL,
  GATEWAY_PRIMARY_MODEL,
  readAiGatewayApiKey,
  resolveGatewayModel,
} from "./chat-config.js";
import { AiGatewayError, callAiGatewayChat } from "./chat-gateway.js";
import {
  callOpenRouterWithFallback,
  resetPrimaryCooldowns,
  type OpenRouterFetch,
} from "./chat-openrouter.js";

function okResponse(content: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

type Handler = (init?: RequestInit) => Promise<Response> | Response;
type Attempt = { url: string; model: string };

/** Fetch stub routing by provider URL; records the attempt order. */
function routedFetch(handlers: { gateway?: Handler; openrouter?: Handler }) {
  const attempts: Attempt[] = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const model = (JSON.parse(String(init?.body ?? "{}")) as { model: string }).model;
    const isGateway = String(url).startsWith(AI_GATEWAY_BASE_URL);
    attempts.push({ url: String(url), model });
    const handler = isGateway ? handlers.gateway : handlers.openrouter;
    if (!handler) throw new Error(`No handler for ${url}`);
    return handler(init);
  }) as unknown as OpenRouterFetch;
  return { attempts, fetchImpl };
}

const GATEWAY_KEY = "test-gateway-key";
const OPENROUTER_KEY = "test-openrouter-key";

describe("gateway config", () => {
  it("defaults to the DeepSeek V4.1 Flash gateway slug", () => {
    expect(GATEWAY_PRIMARY_MODEL).toBe("deepseek/deepseek-v4.1-flash");
    expect(resolveGatewayModel("")).toBe(GATEWAY_PRIMARY_MODEL);
  });

  it("AI_GATEWAY_MODEL overrides the slug, trimmed", () => {
    expect(resolveGatewayModel(" deepseek/deepseek-v4.1-flash-1214 ")).toBe(
      "deepseek/deepseek-v4.1-flash-1214",
    );
  });

  it("reads the gateway key from env, trimmed, empty as unset", () => {
    expect(readAiGatewayApiKey({ AI_GATEWAY_API_KEY: " key " })).toBe("key");
    expect(readAiGatewayApiKey({ AI_GATEWAY_API_KEY: "  " })).toBeNull();
    expect(readAiGatewayApiKey({})).toBeNull();
  });
});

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
    }) as unknown as OpenRouterFetch;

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
    // No OpenRouter-specific routing params leak into gateway requests.
    expect(seenBody).not.toHaveProperty("provider");
    expect(result.choices[0]?.message.content).toBe("Gateway answer.");
  });

  it("throws AiGatewayError with status and model on an HTTP failure", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response("monthly cap reached", { status: 403 }),
    ) as unknown as OpenRouterFetch;
    await expect(
      callAiGatewayChat({
        apiKey: GATEWAY_KEY,
        body: { model: GATEWAY_PRIMARY_MODEL, messages: [{ role: "user", content: "Hi" }] },
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "AiGatewayError", status: 403, model: GATEWAY_PRIMARY_MODEL });
  });

  it("throws a 502 AiGatewayError when the gateway returns no choices", async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [] }), { status: 200 }),
    ) as unknown as OpenRouterFetch;
    await expect(
      callAiGatewayChat({
        apiKey: GATEWAY_KEY,
        body: { model: GATEWAY_PRIMARY_MODEL, messages: [{ role: "user", content: "Hi" }] },
        fetchImpl,
      }),
    ).rejects.toBeInstanceOf(AiGatewayError);
  });
});

describe("provider selection in callOpenRouterWithFallback", () => {
  beforeEach(() => {
    resetPrimaryCooldowns();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("tries the gateway first and reports the gateway model id", async () => {
    const { attempts, fetchImpl } = routedFetch({
      gateway: () => okResponse("Gateway answer."),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    const result = await callOpenRouterWithFallback({
      apiKey: OPENROUTER_KEY,
      gatewayApiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
    });
    expect(result.model).toBe(GATEWAY_PRIMARY_MODEL);
    expect(result.response.choices[0]?.message.content).toBe("Gateway answer.");
    expect(attempts).toEqual([
      { url: `${AI_GATEWAY_BASE_URL}/chat/completions`, model: GATEWAY_PRIMARY_MODEL },
    ]);
  });

  it.each([401, 402, 429, 403, 500])(
    "falls back to the OpenRouter chain on a gateway %s",
    async (status) => {
      const { attempts, fetchImpl } = routedFetch({
        gateway: () => new Response("gateway unavailable", { status }),
        openrouter: () => okResponse("OpenRouter answer."),
      });
      const result = await callOpenRouterWithFallback({
        apiKey: OPENROUTER_KEY,
        gatewayApiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      });
      expect(result.model).toBe(DEFAULT_OPENROUTER_MODEL);
      expect(result.response.choices[0]?.message.content).toBe("OpenRouter answer.");
      expect(attempts.map((attempt) => attempt.model)).toEqual([
        GATEWAY_PRIMARY_MODEL,
        DEFAULT_OPENROUTER_MODEL,
      ]);
    },
  );

  it("falls back to the OpenRouter chain when the gateway attempt times out", async () => {
    const { attempts, fetchImpl } = routedFetch({
      gateway: (init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("The operation was aborted", "AbortError")),
          );
        }),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    const result = await callOpenRouterWithFallback({
      apiKey: OPENROUTER_KEY,
      gatewayApiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
      attemptTimeoutMs: 20,
    });
    expect(result.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(attempts.map((attempt) => attempt.model)).toEqual([
      GATEWAY_PRIMARY_MODEL,
      DEFAULT_OPENROUTER_MODEL,
    ]);
  });

  it("cools the gateway down after a failure, so the next call goes straight to the chain", async () => {
    const { attempts, fetchImpl } = routedFetch({
      gateway: () => new Response("window cap", { status: 429 }),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    const base = {
      apiKey: OPENROUTER_KEY,
      gatewayApiKey: GATEWAY_KEY,
      messages: [{ role: "user", content: "Hi" }] as const,
      tools: [] as const,
      fetchImpl,
    };
    await callOpenRouterWithFallback({ ...base, messages: [...base.messages], tools: [] });
    attempts.length = 0;
    const second = await callOpenRouterWithFallback({ ...base, messages: [...base.messages], tools: [] });
    expect(second.model).toBe(DEFAULT_OPENROUTER_MODEL);
    expect(attempts.map((attempt) => attempt.model)).toEqual([DEFAULT_OPENROUTER_MODEL]);
  });

  it("reports an overridden gateway model id", async () => {
    const { fetchImpl } = routedFetch({
      gateway: () => okResponse("Gateway answer."),
    });
    const result = await callOpenRouterWithFallback({
      apiKey: OPENROUTER_KEY,
      gatewayApiKey: GATEWAY_KEY,
      gatewayModel: "deepseek/deepseek-v4.1-flash-1214",
      messages: [{ role: "user", content: "Hi" }],
      tools: [],
      fetchImpl,
    });
    expect(result.model).toBe("deepseek/deepseek-v4.1-flash-1214");
  });

  it("does not fall back on a non-fallback gateway error", async () => {
    const { attempts, fetchImpl } = routedFetch({
      gateway: () => new Response("bad request", { status: 400 }),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    await expect(
      callOpenRouterWithFallback({
        apiKey: OPENROUTER_KEY,
        gatewayApiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "OpenRouterError", status: 400 });
    expect(attempts.map((attempt) => attempt.model)).toEqual([GATEWAY_PRIMARY_MODEL]);
  });

  it("surfaces the gateway failure when there is no OpenRouter key to fall back to", async () => {
    const { attempts, fetchImpl } = routedFetch({
      gateway: () => new Response("window cap", { status: 429 }),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    await expect(
      callOpenRouterWithFallback({
        apiKey: "",
        gatewayApiKey: GATEWAY_KEY,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      }),
    ).rejects.toMatchObject({ name: "OpenRouterError", status: 429, model: GATEWAY_PRIMARY_MODEL });
    expect(attempts.map((attempt) => attempt.model)).toEqual([GATEWAY_PRIMARY_MODEL]);
  });

  it.each([401, 402])(
    "surfaces the gateway %s when there is no OpenRouter key to fall back to",
    async (status) => {
      const { attempts, fetchImpl } = routedFetch({
        gateway: () => new Response("gateway rejected the request", { status }),
        openrouter: () => okResponse("OpenRouter answer."),
      });
      await expect(
        callOpenRouterWithFallback({
          apiKey: "",
          gatewayApiKey: GATEWAY_KEY,
          messages: [{ role: "user", content: "Hi" }],
          tools: [],
          fetchImpl,
        }),
      ).rejects.toMatchObject({ name: "OpenRouterError", status, model: GATEWAY_PRIMARY_MODEL });
      expect(attempts.map((attempt) => attempt.model)).toEqual([GATEWAY_PRIMARY_MODEL]);
    },
  );

  it("retries the gateway during its cooldown when there is no OpenRouter key", async () => {
    const gw = GATEWAY_KEY;
    const { attempts, fetchImpl } = routedFetch({
      gateway: () => new Response("upstream down", { status: 500 }),
      openrouter: () => okResponse("OpenRouter answer."),
    });
    const call = () =>
      callOpenRouterWithFallback({
        apiKey: "",
        gatewayApiKey: gw,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      });
    await expect(call()).rejects.toMatchObject({ name: "OpenRouterError", status: 500 });
    attempts.length = 0;
    await expect(call()).rejects.toMatchObject({ name: "OpenRouterError", status: 500 });
    // The second call retried the gateway despite the cooldown and
    // never sent an empty key to OpenRouter.
    expect(attempts.map((attempt) => attempt.model)).toEqual([GATEWAY_PRIMARY_MODEL]);
  });

  it.each([null, ""])(
    "keeps the legacy OpenRouter-only behavior when the gateway key is %s",
    async (gatewayApiKey) => {
      const { attempts, fetchImpl } = routedFetch({
        gateway: () => okResponse("Gateway answer."),
        openrouter: () => okResponse("OpenRouter answer."),
      });
      const result = await callOpenRouterWithFallback({
        apiKey: OPENROUTER_KEY,
        gatewayApiKey,
        messages: [{ role: "user", content: "Hi" }],
        tools: [],
        fetchImpl,
      });
      expect(result.model).toBe(DEFAULT_OPENROUTER_MODEL);
      expect(result.response.choices[0]?.message.content).toBe("OpenRouter answer.");
      expect(attempts.map((attempt) => attempt.model)).toEqual([DEFAULT_OPENROUTER_MODEL]);
    },
  );
});
