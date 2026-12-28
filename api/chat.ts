/**
 * Tools → Chat API (no extra Vercel functions).
 * GET  /api/chat              — { available }
 * GET  /api/chat?chats=1      — conversation list (titles only)
 * GET  /api/chat?id=<id>      — one conversation + messages
 * POST /api/chat              — send a turn (optional chatId); persists on success
 * DELETE /api/chat?id=<id>    — delete a conversation
 */
import { z } from "zod";
import {
  badRequest,
  BodyTooLargeError,
  internalError,
  json,
  methodNotAllowed,
  payloadTooLarge,
  readJsonBody,
  unauthorized,
} from "./_lib/api-utils.js";
import { resolveViewer } from "./_lib/auth.js";
import { runChatAgent } from "./_lib/chat-agent.js";
import {
  buildChatSystemPrompt,
  CHAT_AGENT_DEADLINE_MS,
  CHAT_MAX_HISTORY_MESSAGES,
  CHAT_MAX_INPUT_CHARS,
  readAiGatewayApiKey,
  readOpenRouterApiKey,
  resolveScoringWindow,
} from "./_lib/chat-config.js";
import {
  ChatAgentTimeoutError,
  OpenRouterError,
  summarizeOpenRouterErrorBody,
} from "./_lib/chat-openrouter.js";
import {
  appendChatPreferences,
  listChatPreferences,
} from "./_lib/chat-preferences.js";
import { checkChatRateLimit } from "./_lib/chat-rate-limit.js";
import { chatTurnResource, claimChatTurn, type ChatTurnClaim } from "./_lib/chat-turn-claim.js";
import {
  appendViewingLeague,
  resolveViewingLeague,
} from "./_lib/chat-viewing-league.js";
import {
  ChatStoreError,
  deleteChatConversation,
  findChatTurnByClientMessageId,
  getChatConversation,
  getChatRecentMessages,
  listChatConversations,
  persistChatTurn,
} from "./_lib/chat-store.js";

/**
 * Upstream failures that retrying won't fix (key, credits, refusal, missing
 * model), with what to tell the user. Anything else is reported as busy.
 */
function upstreamDeniedMessage(status: number): string | null {
  if (status === 401) return "OpenRouter rejected the chat API key. Check the key settings.";
  if (status === 402) return "The OpenRouter account is out of credits or over its limit.";
  if (status === 403) return "The chat model refused this request.";
  if (status === 404) return "The chat model isn’t available on OpenRouter right now.";
  return null;
}

const historyMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(CHAT_MAX_INPUT_CHARS),
});

const postBodySchema = z.object({
  message: z.string().min(1).max(CHAT_MAX_INPUT_CHARS),
  history: z.array(historyMessageSchema).max(CHAT_MAX_HISTORY_MESSAGES).optional().default([]),
  chatId: z.string().trim().min(1).max(80).optional(),
  /**
   * Idempotency key: a client-generated id for this composed message,
   * stable across retries of the same send. Stored as the user message
   * row's primary key, so a retry replays the stored turn.
   */
  clientMessageId: z.string().trim().min(1).max(80).optional(),
  /** Ranking horizon the user is viewing (ECR removed). */
  horizon: z.enum(["week", "ros", "dynasty", "season_long"]).optional(),
  /** League the user is currently viewing; resolved server-side before use. */
  leagueId: z.string().trim().min(1).max(80).optional(),
  scoringWindow: z.enum(["week", "season_long", "dynasty"]).optional(),
});

/** Replay a stored turn for a retried send (no model call, no re-store). */
function deduplicatedTurnResponse(stored: {
  reply: string;
  chatId: string;
  title: string;
}): Response {
  return json({
    ok: true,
    reply: stored.reply,
    model: "deduplicated",
    toolSteps: 0,
    chatId: stored.chatId,
    title: stored.title,
  });
}

export async function GET(req: Request): Promise<Response> {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return unauthorized("Sign in required.");

    const url = new URL(req.url);
    const chatId = url.searchParams.get("id")?.trim() ?? "";
    if (chatId) {
      const chat = await getChatConversation(viewer.userId, chatId);
      if (!chat) return json({ ok: false, error: "Chat not found.", code: "chat_not_found" }, 404);
      return json({ ok: true, chat });
    }
    if (url.searchParams.get("chats") === "1") {
      const chats = await listChatConversations(viewer.userId);
      return json({ ok: true, chats });
    }

    const available = Boolean(readOpenRouterApiKey() || readAiGatewayApiKey());
    return json({ available });
  } catch (err) {
    return internalError(err);
  }
}

/**
 * vercel.json caps this function at 60s. The agent's own deadline (55s) used to
 * fit because nothing came before it; a retry that waits on the claim spends
 * part of the budget first, so the agent gets what is left, and a takeover
 * with too little left is refused up front instead of being killed mid-call.
 */
const FUNCTION_LIMIT_MS = 60_000;
const FUNCTION_MARGIN_MS = 3_000;
const MIN_AGENT_BUDGET_MS = 15_000;

function turnInProgress(): Response {
  return json(
    {
      ok: false,
      error: "Still working on that message. Try again in a moment.",
      code: "chat_turn_in_progress",
    },
    409,
    { "Retry-After": "5" },
  );
}

export async function POST(req: Request): Promise<Response> {
  const requestStartedAt = Date.now();
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return unauthorized("Sign in required.");

    const apiKey = readOpenRouterApiKey();
    const gatewayApiKey = readAiGatewayApiKey();
    if (!apiKey && !gatewayApiKey) {
      return json(
        { ok: false, error: "Chat unavailable", code: "chat_unavailable" },
        503,
      );
    }

    const rate = await checkChatRateLimit(viewer.userId);
    if (!rate.ok) {
      return json(
        {
          ok: false,
          error: "Rate limit exceeded. Try again in a few minutes.",
          code: "rate_limited",
          retryAfterMs: rate.retryAfterMs,
        },
        429,
        { "Retry-After": String(Math.ceil(rate.retryAfterMs / 1000) || 1) },
      );
    }

    let body: unknown;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err instanceof BodyTooLargeError) return payloadTooLarge();
      body = null;
    }
    const parsed = postBodySchema.safeParse(body);
    if (!parsed.success) {
      return badRequest("Invalid chat payload.", parsed.error.issues);
    }

    // Idempotent retry: if this composed message already has a stored turn,
    // replay its reply instead of paying for a second model call or storing
    // a duplicate. The stored content must match, so a reused key can never
    // answer a different question.
    const clientMessageId = parsed.data.clientMessageId;
    if (clientMessageId) {
      const stored = await findChatTurnByClientMessageId({
        userId: viewer.userId,
        clientMessageId,
        conversationId: parsed.data.chatId ?? null,
      });
      if (stored && stored.userContent === parsed.data.message.trim()) {
        return deduplicatedTurnResponse(stored);
      }
    }

    // Single-flight: a retry that arrives while the original request is still
    // running must not start a second model call. One request per key claims it;
    // the others wait for its stored turn and replay it.
    let claim: Extract<ChatTurnClaim, { status: "claimed" }> | null = null;
    if (clientMessageId) {
      const found: { turn: Awaited<ReturnType<typeof findChatTurnByClientMessageId>> } = { turn: null };
      const outcome = await claimChatTurn(
        chatTurnResource(viewer.userId, clientMessageId),
        async () => {
          const stored = await findChatTurnByClientMessageId({
            userId: viewer.userId,
            clientMessageId,
            conversationId: parsed.data.chatId ?? null,
          });
          found.turn = stored && stored.userContent === parsed.data.message.trim() ? stored : null;
          return found.turn !== null;
        },
      );
      if (outcome.status === "replay" && found.turn) return deduplicatedTurnResponse(found.turn);
      if (outcome.status === "busy") return turnInProgress();
      if (outcome.status === "claimed") claim = outcome;
    }

    // What is left of the function's 60s after any claim wait.
    const remainingAgentBudgetMs = () => Math.min(
      CHAT_AGENT_DEADLINE_MS,
      FUNCTION_LIMIT_MS - FUNCTION_MARGIN_MS - (Date.now() - requestStartedAt),
    );
    if (remainingAgentBudgetMs() < MIN_AGENT_BUDGET_MS) {
      // Not enough time to answer before the platform kills the request: give
      // the claim back and let the next send start with a full budget.
      await claim?.release(new Error("no time left after waiting on the claim"));
      return turnInProgress();
    }

    let failure: unknown;
    try {
      // Owned transcript is the source of truth for prior turns. Client-supplied
      // history is accepted by the schema for backwards compatibility but never
      // passed to the model when a chatId is set (and unused for new chats).
      let history: Array<{ role: "user" | "assistant"; content: string }> = [];
      if (parsed.data.chatId) {
        const recent = await getChatRecentMessages(
          viewer.userId,
          parsed.data.chatId,
          CHAT_MAX_HISTORY_MESSAGES,
        );
        if (!recent) {
          return json({ ok: false, error: "Chat not found.", code: "chat_not_found" }, 404);
        }
        history = recent;
      }

      // Resolve the viewing league first: with no explicit window or horizon,
      // a dynasty league defaults to the dynasty window, matching the cached
      // waiver grades for that league.
      const viewingLeague = await resolveViewingLeague(viewer.sleeperUserId, parsed.data.leagueId);
      const scoringWindow = resolveScoringWindow({
        scoringWindow: parsed.data.scoringWindow,
        horizon: parsed.data.horizon,
        isDynasty: viewingLeague?.isDynasty,
      });
      const preferences = await listChatPreferences(viewer.userId);
      const systemPrompt = appendViewingLeague(
        appendChatPreferences(
          buildChatSystemPrompt(scoringWindow),
          preferences,
        ),
        viewingLeague,
      );

      // Measured here, not before the reads above: the agent's timer starts
      // now, so time already spent on history, league and preferences counts.
      const agentBudgetMs = remainingAgentBudgetMs();
      if (agentBudgetMs < MIN_AGENT_BUDGET_MS) {
        failure = new Error("no time left after loading chat context");
        return turnInProgress();
      }

      const result = await runChatAgent({
        apiKey: apiKey ?? "",
        gatewayApiKey,
        deadlineMs: agentBudgetMs,
        userMessage: parsed.data.message.trim(),
        history,
        systemPrompt,
        scoringWindow,
        ctx: {
          userId: viewer.userId,
          sleeperUserId: viewer.sleeperUserId,
          scoringWindow,
          defaultLeagueId: viewingLeague?.id,
        },
      });

      let saved: { chatId: string; title: string };
      try {
        saved = await persistChatTurn({
          userId: viewer.userId,
          conversationId: parsed.data.chatId,
          userMessage: parsed.data.message.trim(),
          assistantMessage: result.reply,
          clientMessageId: clientMessageId ?? null,
        });
      } catch (err) {
        if (err instanceof ChatStoreError && err.code === "chat_not_found") {
          return json({ ok: false, error: "Chat not found.", code: "chat_not_found" }, 404);
        }
        // A concurrent twin of this same send may have won the primary-key
        // race and stored the turn first; replay its reply rather than error.
        if (clientMessageId) {
          const stored = await findChatTurnByClientMessageId({
            userId: viewer.userId,
            clientMessageId,
            conversationId: parsed.data.chatId ?? null,
          }).catch(() => null);
          if (stored && stored.userContent === parsed.data.message.trim()) {
            return deduplicatedTurnResponse(stored);
          }
        }
        throw err;
      }

      return json({
        ok: true,
        reply: result.reply,
        model: result.model,
        toolSteps: result.toolSteps,
        chatId: saved.chatId,
        title: saved.title,
      });
    } catch (err) {
      failure = err;
      throw err;
    } finally {
      // Hand the key back: a failed turn frees it for an immediate retry.
      await claim?.release(failure);
    }
  } catch (err) {
    if (err instanceof OpenRouterError || err instanceof ChatAgentTimeoutError) {
      if (err instanceof OpenRouterError) {
        console.error(
          "[chat POST] upstream",
          err.status,
          err.model ?? "unknown-model",
          summarizeOpenRouterErrorBody(err.body),
        );
        const denied = upstreamDeniedMessage(err.status);
        if (denied) {
          // 502, not 503: these don't clear on retry.
          return json({ ok: false, error: denied, code: "chat_upstream_denied" }, 502);
        }
      } else {
        console.error("[chat POST] upstream", "timeout");
      }
      return json(
        {
          ok: false,
          error: "The chat model is busy. Try again shortly.",
          code: "chat_upstream_unavailable",
        },
        503,
      );
    }
    console.error("[chat POST]", err instanceof Error ? err.message : err);
    return internalError(err);
  }
}

export async function DELETE(req: Request): Promise<Response> {
  try {
    const viewer = await resolveViewer(req);
    if (!viewer) return unauthorized("Sign in required.");

    const url = new URL(req.url);
    const chatId = url.searchParams.get("id")?.trim() ?? "";
    if (!chatId) return badRequest("Missing chat id.");

    const deleted = await deleteChatConversation(viewer.userId, chatId);
    return json({ ok: true, deleted });
  } catch (err) {
    return internalError(err);
  }
}

export async function PUT(req: Request): Promise<Response> {
  void req;
  return methodNotAllowed(["GET", "POST", "DELETE"]);
}
