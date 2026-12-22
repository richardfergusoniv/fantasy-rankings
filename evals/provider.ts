/**
 * Promptfoo provider that runs the real chat agent in-process.
 *
 * The agent loop, system prompt, tool definitions, and OpenRouter call
 * are production code. Only the tool dispatcher is swapped: it serves
 * the case's frozen fixture payloads and records the trajectory, so
 * assertions can check tool selection and label fidelity against a
 * known answer. Nothing here touches the database, the dashboard
 * cache, or the signed-in user's data.
 */

import { runChatAgent } from "../api/_lib/chat-agent.js";
import { resetPrimaryCooldowns } from "../api/_lib/chat-openrouter.js";
import { CASES, type EvalCase } from "./cases.js";
import { mockOpenRouterFetch, type MockMode } from "./mock-openrouter.js";

export type ProviderOptions = {
  /** Free OpenRouter model id forced as the agent primary. */
  model: string;
  apiKey: string;
  mock?: MockMode;
};

type ProviderContext = { vars?: Record<string, unknown> };

function caseById(id: unknown): EvalCase {
  const found = CASES.find((evalCase) => evalCase.id === id);
  if (!found) throw new Error(`Unknown eval case id: ${String(id)}`);
  return found;
}

export function makeChatProvider(options: ProviderOptions) {
  return async (prompt: string, context?: ProviderContext) => {
    const evalCase = caseById(context?.vars?.caseId);
    const trajectory: Array<{ name: string; args: unknown }> = [];

    const dispatchTool = async (name: string, args: unknown) => {
      trajectory.push({ name, args });
      if (name in evalCase.fixtures) return evalCase.fixtures[name];
      if (name === "remember_preference" || name === "forget_preference") {
        return { ok: true };
      }
      return { ok: false, error: `Tool ${name} has no fixture in case ${evalCase.id}.` };
    };

    // A model that failed in an earlier case sits in cooldown and would
    // be reordered behind the chain, masking exactly what we test.
    resetPrimaryCooldowns();

    const result = await runChatAgent({
      apiKey: options.apiKey,
      userMessage: prompt,
      ctx: {
        userId: "eval-user",
        sleeperUserId: "eval-sleeper",
        defaultLeagueId: "eval-league-1",
        scoringWindow: evalCase.scoringWindow,
      },
      scoringWindow: evalCase.scoringWindow,
      primaryModel: options.model,
      dispatchTool,
      fetchImpl: options.mock ? mockOpenRouterFetch(evalCase, options.mock) : undefined,
    });

    return {
      output: JSON.stringify({
        reply: result.reply,
        model: result.model,
        toolSteps: result.toolSteps,
        trajectory,
      }),
    };
  };
}
