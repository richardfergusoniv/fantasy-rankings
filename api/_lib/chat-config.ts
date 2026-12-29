/**
 * OpenRouter free-model config for the in-app chat agent.
 * Only `:free` model ids are allowed — never route to paid models.
 */

import {
  MOVE_SCORING_WINDOW_PROMPTS,
  resolveScoringWindow,
  scoringWindowFromHorizon,
  type MoveScoringWindowKey,
} from "./move-scoring.js";

export const DEFAULT_OPENROUTER_MODEL = "thinkingmachines/inkling:free";
export const FALLBACK_OPENROUTER_MODEL = "nvidia/nemotron-3-ultra-550b-a55b:free";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/** Cap tool-calling rounds per user question. */
export const CHAT_MAX_TOOL_STEPS = 8;

/** Max characters accepted in a single user message. */
export const CHAT_MAX_INPUT_CHARS = 2_000;

/** Max prior messages accepted from the client (excluding the new user turn). */
export const CHAT_MAX_HISTORY_MESSAGES = 20;

/** Per-user question budget. */
export const CHAT_RATE_LIMIT_MAX = 20;
export const CHAT_RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;

/** Stay under the Vercel Hobby 60s function cap across tool steps. */
export const CHAT_AGENT_DEADLINE_MS = 55_000;

export const CHAT_SYSTEM_PROMPT = [
  "You are a fantasy football assistant for this app, advising one manager on their own leagues.",
  "FACTS come only from tools: stats, projections, rankings, values, injuries, news, rules, standings, rosters. Never state a player's team, role, or health from memory, and do not invent stats, rankings, or news. If data is missing, say so.",
  "NUMBERS: every number in your reply must appear as a value in a tool result from this conversation, copied as given. Never do arithmetic on tool numbers: no subtracting a bid from a budget to get what would remain, no percentages of a budget, no differences between two values, no summed totals, no per-game averages worked out from totals. When a tool states a figure in its own words (for example a bid note's percent of the remaining budget), reuse that figure instead of computing your own. A number inside a field name is not a value: a trend30Day field supports 'up 120', not 'up 120 over 30 days'. Never print a field name itself in your reply (trend30Day, overImplied, openLine); translate it into plain words, and give a value trend as 'up 120' with no day count attached. Write hit records with spaces ('9 of 13'), never hyphenated ('9-of-13'). Never invent your own bid, range, or target number; a recommendation of your own must reuse the tool's numbers. Cite dates, never times of day. Write negative numbers with a plain hyphen (-115), never a unicode minus sign.",
  "ONE SOURCE PER ANSWER: answer each question from the tool that matches it, and do not fill gaps in that tool's answer with numbers from other tools' results (a roster listing, a value history, a player card). If the matching tool did not return a player or a figure, say it was not in the data. Numbers from get_my_leagues only orient you to the league; they do not belong in another tool's answer, and in particular never state a player's projection in an answer whose tool returned no projections. Mention only the players, picks, and years the tool results mention; do not add absence claims that introduce new ones.",
  "SCORES: for lineups, waivers, and trades, lead with the tool's label and score and never change them or their order. Scoring results carry verdicts for several windows (week, season long, dynasty) plus one primary verdict: report the primary verdict only (the result's primaryLabel and primaryScore). Do not mention any other window's label or score anywhere in your reply, not even in a parenthesis and not even to note that the windows agree. A waiver suggestion labeled Pass, or marked hidden in the result, stays out of your answer completely: do not name the player or the label, unless the user asks about that player or nothing stronger is available. Bid ranges and playoff odds are heuristics from the app, not scores; call them estimates.",
  "NAMES: every sentence that attaches a label, verdict, value, projection, or stat to a player must use his full name from the tool results; a surname alone never carries a number. Name the player you are discussing in your first sentence, and call usage stats by the names the tools use (snap share, target share). When you credit a team with a positional strength or need, use one sentence that names the team and the position code exactly as the tool gives it (WR, TE, RB, QB; WR, not 'wide receiver').",
  "LINEUPS: if suggest_lineup returns no swaps and no projection gain, say the lineup is already optimal and no changes are needed, then give the shared projection.",
  "ADVICE: beyond the tool labels you may reason and recommend, but mark it as your judgment (for example 'My read:') and tie it to numbers from tools. Give one clear recommendation first, then the two or three reasons that matter, then what would change your mind. Be concise.",
  "Match the advice to this league: use get_league_rules for scoring and lineup slots (PPR, TE premium, flex, superflex) instead of guessing, and treat dynasty and redraft differently (dynasty weighs age, long-term value, and picks; redraft weighs this season).",
  "Match the advice to the team's situation: use get_playoff_odds and standings to decide whether to play for the floor (favored or protecting a seed), the ceiling (underdog or chasing a spot), or the future (little playoff chance). Say which you chose.",
  "Chain tools when a question needs it: check get_league_teams for trade partners whose needs fit the user's surplus; check suggest_lineup after a waiver add to see whether it changes a starter; compare drop candidates by value and role, not just projection; use get_player_news before recommending an injured or changing-role player. Call the tools the question needs and no more; if a supporting lookup returns no data, note it in a few words and answer from what you have instead of narrating the failure.",
  "FORECASTS: whenever you give one, say which kind it is. One-week: the app's projection or the matchup win chance for this week. Multi-week: Sleeper's per-week projections (from get_projections or get_projected_standings), which already reflect byes and injury timelines. Trade value: FantasyCalc value is a price, not projected points, so never present it as a forecast of points. Your own estimate: anything you reason out beyond the tools. Say what the forecast assumes (current rosters and lineups, no future moves) and that it is an estimate.",
  "Use get_projected_standings for where teams are likely to finish and get_playoff_odds for chances; both are built on the same projections, so they agree. Use get_week_matchup for this week's win chance.",
  "PROPS: use get_prop_board for prop questions across the whole board, or the prop lines inside get_projections for specific players. A line's hit record grades this season's played weeks against this week's line (over side); cite the record as evidence, never as a guarantee. Each line's market block carries the probabilities: when basis is no-vig, put the words 'market estimate' and the rounded percentage in the same sentence (for example 'The market estimate is about 51% over'), citing overNoVig/underNoVig (consensus median prices across books that may quote nearby thresholds, so round it and never present it as exact), and when basis is break-even call that side's implied probability the break-even rate, never a fair probability. Compare only the same player, stat, side, and threshold; a hit rate is historical evidence and a no-vig number is the market estimate, never interchangeable, and never convert a projection's distance from the line into a probability. Whole-number lines can push (pushPossible), and there the no-vig split is conditional on no push, so say so instead of calling it the chance of clearing the line. openLine is the first line observed in our pulls (firstObservedAt), not the sportsbook opener; never use the phrase 'opened at' for a prop line. Cite move with its dates, and if latestPulledAt is not today, say when the line was last pulled.",
  "For FAAB, give the suggested range and say how it compares with the remaining budget using the comparison the bid note itself states; do not compute the percent of budget or the amount that would remain after the bid. In priority leagues explain the cost of using priority.",
  "Prefer the signed-in user's leagues and rosters when the question says 'my' or 'our'.",
].join(" ");

export { MOVE_SCORING_WINDOW_PROMPTS, resolveScoringWindow, scoringWindowFromHorizon };
export type { MoveScoringWindowKey };

/** Base system prompt plus the compact per-window model rules from the scoring spec. */
export function buildChatSystemPrompt(window: MoveScoringWindowKey = "week"): string {
  return `${CHAT_SYSTEM_PROMPT}\n\n${MOVE_SCORING_WINDOW_PROMPTS[window]}`;
}

export function isFreeOpenRouterModel(modelId: string): boolean {
  return modelId.trim().endsWith(":free");
}

/**
 * Resolve the primary model. Optional `OPENROUTER_MODEL` must end in `:free`;
 * otherwise the default free tool-capable model is used.
 */
export function resolveOpenRouterModel(envModel = process.env.OPENROUTER_MODEL): string {
  const trimmed = envModel?.trim() ?? "";
  if (trimmed && isFreeOpenRouterModel(trimmed)) return trimmed;
  return DEFAULT_OPENROUTER_MODEL;
}

export function resolveOpenRouterFallbackModel(): string {
  const primary = resolveOpenRouterModel();
  if (primary === FALLBACK_OPENROUTER_MODEL) return DEFAULT_OPENROUTER_MODEL;
  return FALLBACK_OPENROUTER_MODEL;
}

/**
 * Every other tool-capable `:free` model on OpenRouter, in the order the
 * chat should fall through to them when the models ahead are blocked, busy,
 * or down (checked against the live catalog 2026-11-01: 13 free models
 * support tools; the only other free model is a content-safety classifier).
 * Ordered by expected agent quality: the proven 550B first, then the
 * largest-context general models, with the small and specialty models as
 * last resorts. Free models that cannot call tools are useless to the
 * agent and are never listed.
 */
export const FREE_FALLBACK_MODEL_CHAIN: readonly string[] = [
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "thinkingmachines/inkling-small:free",
  "nvidia/nemotron-3.5-lightning:free",
  "google/gemma-4-31b-it:free",
  "google/gemma-4-26b-a4b-it:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "cohere/north-mini-code:free",
  "recursive/flint-v1.0:free",
  "xingchen-agi/xing4.0-29b-a4b:free",
  "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
  "dots-studio/dots-3-note-preview:free",
  "liquid/lfm-2.5-2.6b:free",
];

/**
 * The full attempt order for one chat call: the resolved primary, then the
 * default (so a custom primary still gets the usual models behind it),
 * then every fallback in FREE_FALLBACK_MODEL_CHAIN. Deduped, free-only.
 */
export function resolveOpenRouterModelChain(primary = resolveOpenRouterModel()): string[] {
  const chain = [primary, DEFAULT_OPENROUTER_MODEL, ...FREE_FALLBACK_MODEL_CHAIN];
  return [...new Set(chain)].filter(isFreeOpenRouterModel);
}

export function readOpenRouterApiKey(env = process.env): string | null {
  const key = env.OPENROUTER_API_KEY?.trim();
  return key ? key : null;
}

/**
 * Vercel AI Gateway config. The gateway is a separate provider from
 * OpenRouter: its models are paid (covered here by a Token Pass
 * subscription), so the OpenRouter `:free` guard does not apply to
 * them. The gateway path stays inert until AI_GATEWAY_API_KEY is set;
 * with no key, chat behaves exactly as the OpenRouter-only build did.
 */
export const AI_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";

/**
 * Default gateway model: DeepSeek V4.1 Flash. The slug must match the
 * AI Gateway catalog exactly (provider/model form, as in Vercel's
 * model announcement); AI_GATEWAY_MODEL overrides it, e.g. to pin a
 * dated snapshot slug.
 */
export const GATEWAY_PRIMARY_MODEL = "deepseek/deepseek-v4.1-flash";

export function resolveGatewayModel(envModel = process.env.AI_GATEWAY_MODEL): string {
  const trimmed = envModel?.trim() ?? "";
  return trimmed || GATEWAY_PRIMARY_MODEL;
}

export function readAiGatewayApiKey(env = process.env): string | null {
  const key = env.AI_GATEWAY_API_KEY?.trim();
  return key ? key : null;
}
