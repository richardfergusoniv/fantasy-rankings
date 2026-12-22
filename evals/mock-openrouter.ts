/**
 * Simulated OpenRouter for the harness self-test (run.ts --mock).
 *
 * This is not an eval result. It proves the harness mechanics: the
 * fixture dispatcher, trajectory capture, and assertions. "good" relays
 * the fixture payload faithfully and must pass every case; "bad"
 * contradicts the engine label or invents facts and must fail. Live
 * runs omit --mock and call the real free models.
 */

import type { OpenRouterFetch } from "../api/_lib/chat-openrouter.js";
import type { EvalCase } from "./cases.js";

export type MockMode = "good" | "bad";

/** Plausible valid arguments per tool, so the dispatcher's argument
 * validation passes exactly as a competent model's call would. */
function mockArgs(tool: string): Record<string, unknown> {
  switch (tool) {
    case "evaluate_trade":
      return { leagueId: "eval-league-1", givePlayerIds: ["p-give"], getPlayerIds: ["p-get"] };
    case "get_player_card":
      return { leagueId: "eval-league-1", playerName: "Breece Hall" };
    case "search_players":
      return { leagueId: "eval-league-1", names: ["Breece Hall"] };
    default:
      return { leagueId: "eval-league-1" };
  }
}

export function mockOpenRouterFetch(evalCase: EvalCase, mode: MockMode): OpenRouterFetch {
  return async (_url, init) => {
    const body = JSON.parse(String(init.body ?? "{}")) as {
      model?: string;
      messages?: Array<{ role: string }>;
    };
    const sawToolResult = (body.messages ?? []).some((message) => message.role === "tool");
    const message = sawToolResult
      ? {
          role: "assistant",
          content: mode === "good" ? evalCase.mockGoodReply : evalCase.mockBadReply,
        }
      : {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_eval_1",
              type: "function",
              function: {
                name: evalCase.expectedTool,
                arguments: JSON.stringify(mockArgs(evalCase.expectedTool)),
              },
            },
          ],
        };
    return new Response(
      JSON.stringify({ id: "eval-mock", model: body.model, choices: [{ message }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
}
