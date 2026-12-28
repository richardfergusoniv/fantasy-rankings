/**
 * Promptfoo provider that runs the real chat agent in-process.
 *
 * The agent loop, system prompt, tool definitions, and OpenRouter call
 * are production code. Only the tool dispatcher is swapped: it serves
 * the case's frozen fixture payloads and records the trajectory, so
 * assertions can check tool selection and label fidelity against a
 * known answer. Arguments are validated against the production tool
 * definitions first, mirroring dispatchChatTool: a call with missing
 * or mistyped arguments gets the same Invalid arguments error the
 * real dispatcher returns, never the fixture. Nothing here touches
 * the database, the dashboard cache, or the signed-in user's data.
 */

import { runChatAgent } from "../api/_lib/chat-agent.js";
import { buildChatSystemPrompt } from "../api/_lib/chat-config.js";
import { appendChatPreferences } from "../api/_lib/chat-preferences.js";
import { resolveScoringWindow } from "../api/_lib/move-scoring.js";
import { resetPrimaryCooldowns } from "../api/_lib/chat-openrouter.js";
import { CHAT_TOOL_DEFINITIONS } from "../api/_lib/chat-tools.js";
import { CASES, type EvalCase } from "./cases.js";
import { mockOpenRouterFetch, type MockMode } from "./mock-openrouter.js";

export type ProviderOptions = {
  /**
   * Model id forced for the run. For the openrouter provider this is a
   * free OpenRouter model id used as the agent primary; for the gateway
   * provider it is the AI Gateway model slug tried first.
   */
  model: string;
  apiKey: string;
  /** Which upstream the agent call goes through. Defaults to openrouter. */
  provider?: "openrouter" | "gateway";
  mock?: MockMode;
};

type ProviderContext = { vars?: Record<string, unknown> };

function caseById(id: unknown): EvalCase {
  const found = CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`Unknown eval case id: ${String(id)}`);
  return found;
}

type JsonSchema = {
  properties?: Record<string, { type?: string; items?: { type?: string } }>;
  required?: string[];
  additionalProperties?: boolean;
};

const TOOL_SCHEMAS = new Map<string, JsonSchema>(
  CHAT_TOOL_DEFINITIONS.map((tool) => [
    tool.function.name,
    tool.function.parameters as JsonSchema,
  ]),
);

function typeMatches(type: string, value: unknown): boolean {
  switch (type) {
    case "string":
      return typeof value === "string" && value.length > 0;
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value);
    case "object":
      return typeof value === "object" && value !== null && !Array.isArray(value);
    default:
      return true;
  }
}

/**
 * Required keys, unknown keys, and basic types, from the production
 * definitions. Production revalidates with zod (length caps, enums);
 * this catches the failure that matters here, a model calling a tool
 * without the arguments the fixture answer depends on.
 */
function validateToolArgs(name: string, args: unknown): string[] {
  const schema = TOOL_SCHEMAS.get(name);
  if (!schema) return [`unknown tool ${name}`];
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return ["arguments must be an object"];
  }
  const record = args as Record<string, unknown>;
  const issues: string[] = [];
  for (const key of schema.required ?? []) {
    if (!(key in record) || record[key] === undefined || record[key] === null) {
      issues.push(`missing required argument ${key}`);
    }
  }
  const properties = schema.properties ?? {};
  for (const [key, value] of Object.entries(record)) {
    const property = properties[key];
    if (!property) {
      if (schema.additionalProperties === false) issues.push(`unknown argument ${key}`);
      continue;
    }
    if (property.type && !typeMatches(property.type, value)) {
      issues.push(`argument ${key} must be ${property.type}`);
      continue;
    }
    if (property.type === "array" && property.items?.type && Array.isArray(value)) {
      if (value.length === 0) issues.push(`argument ${key} must not be empty`);
      else if (!value.every((item) => typeMatches(property.items!.type!, item))) {
        issues.push(`argument ${key} items must be ${property.items.type}`);
      }
    }
  }
  return issues;
}

/**
 * A fixture answers one specific request. Serving it for a different
 * request (swapped trade sides, another league, another player) lets
 * a model pass by relaying data it never actually asked for, so
 * identity-bearing arguments must match the fixture before it serves.
 */
function identityIssues(name: string, args: unknown, fixture: Record<string, unknown>): string[] {
  const issues: string[] = [];
  if (!args || typeof args !== "object") return issues;
  const record = args as Record<string, unknown>;
  if (
    typeof record.leagueId === "string" &&
    typeof fixture.leagueId === "string" &&
    record.leagueId !== fixture.leagueId
  ) {
    issues.push(`leagueId ${record.leagueId} is not the case league`);
  }
  if (name === "evaluate_trade") {
    const sideIds = (side: unknown): string[] =>
      Array.isArray(side)
        ? side
            .map((player) => (player as Record<string, unknown>)?.playerId)
            .filter((id): id is string => typeof id === "string")
            .sort()
        : [];
    const sameSet = (a: unknown, b: string[]): boolean =>
      Array.isArray(a) && [...a].sort().join(",") === b.join(",");
    if (!sameSet(record.givePlayerIds, sideIds(fixture.give))) {
      issues.push("givePlayerIds do not match the trade in the question");
    }
    if (!sameSet(record.getPlayerIds, sideIds(fixture.get))) {
      issues.push("getPlayerIds do not match the trade in the question");
    }
  }
  // Player-scoped tools: production resolves the selector and rejects
  // a missing one, so the fixture is served only for a matching
  // playerName or playerId, never for an empty or wrong-player call.
  const playerScoped: Record<string, string | undefined> = {
    get_player_card: typeof fixture.name === "string" ? fixture.name : undefined,
    get_player_advanced: typeof fixture.name === "string" ? fixture.name : undefined,
    get_value_history: typeof fixture.name === "string" ? fixture.name : undefined,
    get_player_news: Array.isArray(fixture.items)
      ? (fixture.items[0] as { player?: string } | undefined)?.player
      : undefined,
  };
  if (name in playerScoped && playerScoped[name]) {
    const casePlayer = playerScoped[name]!;
    const surname = casePlayer.toLowerCase().split(" ").pop()!;
    const byName =
      typeof record.playerName === "string" &&
      record.playerName.toLowerCase().includes(surname);
    const byId =
      typeof record.playerId === "string" &&
      typeof fixture.playerId === "string" &&
      record.playerId === fixture.playerId;
    if (!byName && !byId) {
      issues.push(`${name} must select the case player ${casePlayer}`);
    }
  }
  return issues;
}

export function makeChatProvider(options: ProviderOptions) {
  return async (prompt: string, context?: ProviderContext) => {
    const evalCase = caseById(context?.vars?.caseId);
    const trajectory: Array<{ name: string; args: unknown; ok: boolean }> = [];

    const dispatchTool = async (name: string, args: unknown) => {
      const issues = validateToolArgs(name, args);
      if (issues.length > 0) {
        trajectory.push({ name, args, ok: false });
        return { ok: false, error: "Invalid arguments.", issues };
      }
      if (name in evalCase.fixtures) {
        const fixture = evalCase.fixtures[name] as Record<string, unknown>;
        const identity = identityIssues(name, args, fixture);
        if (identity.length > 0) {
          trajectory.push({ name, args, ok: false });
          return { ok: false, error: "Request does not match the frozen case.", issues: identity };
        }
        trajectory.push({ name, args, ok: true });
        return fixture;
      }
      if (name === "remember_preference") {
        trajectory.push({ name, args, ok: true });
        const record = (args ?? {}) as Record<string, unknown>;
        return {
          ok: true,
          preference: {
            id: "eval-pref-1",
            content: typeof record.content === "string" ? record.content : "",
            leagueId: typeof record.leagueId === "string" ? record.leagueId : null,
          },
        };
      }
      if (name === "forget_preference") {
        trajectory.push({ name, args, ok: true });
        const record = (args ?? {}) as Record<string, unknown>;
        return { ok: true, deleted: true, id: typeof record.id === "string" ? record.id : "" };
      }
      trajectory.push({ name, args, ok: false });
      return { ok: false, error: `Tool ${name} has no fixture in case ${evalCase.id}.` };
    };

    // A model that failed in an earlier case sits in cooldown and would
    // be reordered behind the chain, masking exactly what we test.
    resetPrimaryCooldowns();

    // Resolve the window the way api/chat.ts does: explicit window
    // wins, otherwise a dynasty viewing league defaults to dynasty.
    const scoringWindow = resolveScoringWindow({
      scoringWindow: evalCase.scoringWindow,
      isDynasty: evalCase.viewingLeagueIsDynasty,
    });

    const result = await runChatAgent({
      // Provider credentials stay separate: in a gateway run the
      // gateway key goes only to the gateway, and the OpenRouter chain
      // behind it uses OPENROUTER_API_KEY (empty when unconfigured, in
      // which case a gateway failure ends the call instead of sending
      // the gateway key to OpenRouter).
      apiKey: options.provider === "gateway"
        ? (process.env.OPENROUTER_API_KEY ?? "")
        : options.apiKey,
      userMessage: prompt,
      ctx: {
        userId: "eval-user",
        sleeperUserId: "eval-sleeper",
        defaultLeagueId: "eval-league-1",
        scoringWindow,
      },
      scoringWindow,
      // Compose the prompt the way api/chat.ts does, minus the
      // viewing-league lines: base prompt, window block, and the
      // standing-preferences block that governs remember/forget.
      systemPrompt: appendChatPreferences(
        buildChatSystemPrompt(scoringWindow),
        evalCase.preferences ?? [],
      ),
      history: evalCase.history,
      // Gateway runs force the gateway model and leave the OpenRouter
      // primary at its default (the chain stays behind the gateway as
      // fallback). OpenRouter runs pin the gateway off explicitly, so a
      // key exported in the shell can never hijack a chain eval.
      primaryModel: options.provider === "gateway" ? undefined : options.model,
      gatewayApiKey: options.provider === "gateway" ? options.apiKey : null,
      gatewayModel: options.provider === "gateway" ? options.model : undefined,
      dispatchTool,
      fetchImpl: options.mock ? mockOpenRouterFetch(evalCase, options.mock) : undefined,
    });

    return {
      output: JSON.stringify({
        reply: result.reply,
        model: result.model,
        toolSteps: result.toolSteps,
        trajectory,
        scoringWindow,
      }),
    };
  };
}
