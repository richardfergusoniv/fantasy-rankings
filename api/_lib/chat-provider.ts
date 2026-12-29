/**
 * Vercel AI Gateway chat completions client and call orchestration.
 *
 * Chat has exactly one provider: the AI Gateway (OpenAI-compatible),
 * authenticated with AI_GATEWAY_API_KEY and serving the configured
 * gateway model (DeepSeek V4.1 Flash by default, covered by a Token
 * Pass subscription). A call gets one attempt plus a single retry on a
 * transient failure (429, 5xx, or a per-attempt timeout); every other
 * failure surfaces to the route as a ChatProviderError. Client-side
 * aborts and deadlines are never retried.
 */
import {
  AI_GATEWAY_BASE_URL,
  CHAT_SYSTEM_PROMPT,
  resolveGatewayModel,
} from "./chat-config.js";
import type { OpenAiToolDefinition } from "./chat-tools.js";

export type ChatMessageRole = "system" | "user" | "assistant" | "tool";

export type ChatCompletionMessage = {
  role: ChatMessageRole;
  content: string | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  name?: string;
};

export type ChatToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ChatCompletionChoice = {
  message: ChatCompletionMessage;
  finish_reason?: string | null;
};

export type ChatCompletionResponse = {
  id?: string;
  model?: string;
  choices: ChatCompletionChoice[];
  error?: { message?: string; code?: number };
};

export type ChatRequest = {
  model: string;
  messages: ChatCompletionMessage[];
  tools?: OpenAiToolDefinition[];
  temperature?: number;
};

export type ChatFetch = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

/** Upstream failure in the shape the chat route reads (status, body, model). */
export class ChatProviderError extends Error {
  readonly status: number;
  readonly body: string;
  readonly model: string | undefined;

  constructor(status: number, body: string, model?: string) {
    super(`AI Gateway request failed (${status})`);
    this.name = "ChatProviderError";
    this.status = status;
    this.body = body;
    this.model = model;
  }
}

export class ChatAgentTimeoutError extends Error {
  constructor(message = "Chat agent deadline exceeded.") {
    super(message);
    this.name = "ChatAgentTimeoutError";
  }
}

/**
 * Log-safe summary of an upstream error body. Guardrail and moderation
 * responses can echo the user's prompt (e.g. `metadata.flagged_input`), so
 * only the diagnostic fields are kept: error code, message, provider, and
 * how many moderation reasons there were (the reasons themselves are
 * free-form and may quote the prompt). A non-JSON body is reported by length only.
 */
export function summarizeChatErrorBody(body: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return `non-JSON body (${body.length} chars)`;
  }
  const error = parsed && typeof parsed === "object" && "error" in parsed
    ? (parsed as { error?: unknown }).error
    : undefined;
  if (!error || typeof error !== "object") return `JSON body without error (${body.length} chars)`;
  const { code, message, metadata } = error as { code?: unknown; message?: unknown; metadata?: unknown };
  const meta = metadata && typeof metadata === "object"
    ? (metadata as { reasons?: unknown; provider_name?: unknown })
    : {};
  const safe = {
    code,
    message: typeof message === "string" ? message.slice(0, 200) : undefined,
    reasonCount: Array.isArray(meta.reasons) ? meta.reasons.length : undefined,
    provider: meta.provider_name,
  };
  return maskChatLogText(JSON.stringify(safe));
}

/**
 * Mask key-like tokens before writing upstream bodies to logs: bearer
 * tokens and `sk-…` provider keys an upstream may echo.
 */
export function maskChatLogText(text: string): string {
  return text
    .replace(/Bearer:?\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/sk-or-[A-Za-z0-9_-]+/g, "sk-or-***")
    .replace(/\bsk-(?!or-\*\*\*)[A-Za-z0-9_-]{8,}/g, "sk-***");
}

const MAX_ERROR_BODY_CHARS = 16_000;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (err instanceof Error && err.name === "AbortError") return true;
  return "name" in err && (err as { name: unknown }).name === "AbortError";
}

/** One gateway chat completions call. No retry; callChatModel owns that. */
export async function callAiGatewayChat(
  args: {
    apiKey: string;
    body: ChatRequest;
    fetchImpl?: ChatFetch;
    signal?: AbortSignal;
  },
): Promise<ChatCompletionResponse> {
  if (args.signal?.aborted) throw new ChatAgentTimeoutError();
  const fetchImpl = args.fetchImpl ?? fetch;
  const payload: Record<string, unknown> = {
    model: args.body.model,
    messages: args.body.messages,
    temperature: args.body.temperature,
  };
  if (args.body.tools) payload.tools = args.body.tools;
  // No provider routing params: the gateway serves the named model itself.
  // Never add tool_choice: the default when tools are present is auto,
  // and some endpoints reject the explicit param.

  let response: Response;
  try {
    response = await fetchImpl(`${AI_GATEWAY_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${args.apiKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
      signal: args.signal,
    });
  } catch (err) {
    if (isAbortError(err) || args.signal?.aborted) throw new ChatAgentTimeoutError();
    throw err;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (err) {
    if (isAbortError(err) || args.signal?.aborted) throw new ChatAgentTimeoutError();
    throw err;
  }
  if (!response.ok) {
    // Keep enough of the body for summarizeChatErrorBody to parse it as
    // JSON (a 500-char cut broke longer guardrail errors); it bounds what is logged.
    throw new ChatProviderError(response.status, text.slice(0, MAX_ERROR_BODY_CHARS), args.body.model);
  }
  let parsed: ChatCompletionResponse;
  try {
    parsed = JSON.parse(text) as ChatCompletionResponse;
  } catch {
    throw new ChatProviderError(502, "Invalid JSON from AI Gateway", args.body.model);
  }
  if (!parsed.choices?.length) {
    throw new ChatProviderError(
      502,
      parsed.error?.message ?? "Empty AI Gateway choices",
      args.body.model,
    );
  }
  return parsed;
}

/** Transient upstream failures worth one retry: rate limit or upstream outage. */
export function shouldRetry(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Per-attempt cap so one slow response cannot starve the agent deadline. */
export const MODEL_ATTEMPT_TIMEOUT_MS = 20_000;

/** Internal marker: an attempt hit the per-attempt cap (not the caller's deadline). */
class ModelAttemptTimeoutError extends Error {
  readonly model: string;
  constructor(model: string) {
    super(`Model attempt timed out: ${model}`);
    this.name = "ModelAttemptTimeoutError";
    this.model = model;
  }
}

/**
 * Call the gateway model. One attempt, plus a single retry when the
 * failure is transient (429, 5xx, or the per-attempt timeout); the
 * retry exists because the gateway is the only provider, so a momentary
 * blip should not fail the whole answer. Non-transient failures (401
 * rejected key, 402 out of allowance, 403, 404) surface immediately:
 * retrying cannot fix them. The caller's abort signal outranks
 * everything: a deadline stops the call and is never retried.
 */
export async function callChatModel(args: {
  apiKey: string;
  messages: ChatCompletionMessage[];
  tools: OpenAiToolDefinition[];
  fetchImpl?: ChatFetch;
  model?: string;
  signal?: AbortSignal;
  attemptTimeoutMs?: number;
}): Promise<{ response: ChatCompletionResponse; model: string }> {
  const model = args.model ?? resolveGatewayModel();
  const attemptTimeoutMs = args.attemptTimeoutMs ?? MODEL_ATTEMPT_TIMEOUT_MS;

  // Do not send tool_choice: "auto" is the default when tools are present.
  const body: ChatRequest = {
    model,
    messages: args.messages,
    tools: args.tools,
    temperature: 0.2,
  };

  const attemptOnce = async (): Promise<ChatCompletionResponse> => {
    const attempt = new AbortController();
    const onParentAbort = () => attempt.abort();
    if (args.signal) {
      if (args.signal.aborted) throw new ChatAgentTimeoutError();
      args.signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const timer = setTimeout(() => attempt.abort(), attemptTimeoutMs);
    try {
      return await callAiGatewayChat({
        apiKey: args.apiKey,
        body,
        fetchImpl: args.fetchImpl,
        signal: attempt.signal,
      });
    } catch (err) {
      if (args.signal?.aborted) throw new ChatAgentTimeoutError();
      // callAiGatewayChat reports any abort as ChatAgentTimeoutError; with
      // the caller's signal still live, the abort was this attempt's timer.
      if (err instanceof ChatAgentTimeoutError) throw new ModelAttemptTimeoutError(model);
      throw err;
    } finally {
      clearTimeout(timer);
      args.signal?.removeEventListener("abort", onParentAbort);
    }
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await attemptOnce();
      return { response, model };
    } catch (err) {
      if (err instanceof ChatAgentTimeoutError) throw err;
      const timedOut = err instanceof ModelAttemptTimeoutError;
      const retryable = timedOut || (err instanceof ChatProviderError && shouldRetry(err.status));
      if (!retryable || attempt === 1) {
        // A call that ends on an attempt timeout must still surface as
        // an upstream failure the route recognizes (busy 503), not a
        // private error it would report as an internal failure.
        if (timedOut) {
          throw new ChatProviderError(
            504,
            `Model attempt timed out after ${attemptTimeoutMs}ms: ${model}`,
            model,
          );
        }
        throw err;
      }
      console.error(
        "[chat] gateway attempt failed; retrying once",
        timedOut ? "timeout" : (err as ChatProviderError).status,
        model,
        err instanceof ChatProviderError ? summarizeChatErrorBody(err.body) : "",
      );
    }
  }
  // Unreachable: the loop always returns or throws by the second attempt.
  throw new ChatProviderError(502, "AI Gateway call ended without a result", model);
}

export function buildInitialMessages(
  history: Array<{ role: "user" | "assistant"; content: string }>,
  userMessage: string,
  systemPrompt: string = CHAT_SYSTEM_PROMPT,
): ChatCompletionMessage[] {
  return [
    { role: "system", content: systemPrompt },
    ...history.map((item) => ({ role: item.role, content: item.content })),
    { role: "user", content: userMessage },
  ];
}
