/**
 * Vercel AI Gateway OpenAI-compatible chat completions client.
 *
 * A separate provider from OpenRouter: models here are paid (covered by
 * a Token Pass subscription), so there is no free-model guard. This is
 * only the single-model call; provider selection and fallback live in
 * callOpenRouterWithFallback (chat-openrouter.ts), which tries the
 * gateway first when AI_GATEWAY_API_KEY is set and otherwise behaves
 * exactly as before. Client-side aborts surface as
 * ChatAgentTimeoutError, matching the OpenRouter caller.
 */
import { AI_GATEWAY_BASE_URL } from "./chat-config.js";
import {
  ChatAgentTimeoutError,
  type ChatCompletionResponse,
  type OpenRouterFetch,
  type OpenRouterRequest,
} from "./chat-openrouter.js";

/**
 * Gateway failure with the same shape the chat route already reads off
 * OpenRouterError (status, body, model). The orchestrator converts it
 * to an OpenRouterError before it can reach the route.
 */
export class AiGatewayError extends Error {
  readonly status: number;
  readonly body: string;
  readonly model: string | undefined;

  constructor(status: number, body: string, model?: string) {
    super(`AI Gateway request failed (${status})`);
    this.name = "AiGatewayError";
    this.status = status;
    this.body = body;
    this.model = model;
  }
}

const MAX_ERROR_BODY_CHARS = 16_000;

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  if (err instanceof Error && err.name === "AbortError") return true;
  return "name" in err && (err as { name: unknown }).name === "AbortError";
}

export async function callAiGatewayChat(
  args: {
    apiKey: string;
    body: OpenRouterRequest;
    fetchImpl?: OpenRouterFetch;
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
  // No OpenRouter-specific routing params (provider.require_parameters):
  // the gateway serves the named model itself.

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
    throw new AiGatewayError(response.status, text.slice(0, MAX_ERROR_BODY_CHARS), args.body.model);
  }
  let parsed: ChatCompletionResponse;
  try {
    parsed = JSON.parse(text) as ChatCompletionResponse;
  } catch {
    throw new AiGatewayError(502, "Invalid JSON from AI Gateway", args.body.model);
  }
  if (!parsed.choices?.length) {
    throw new AiGatewayError(
      502,
      parsed.error?.message ?? "Empty AI Gateway choices",
      args.body.model,
    );
  }
  return parsed;
}
