/**
 * Golden cases for the chat eval suite, version 1: tool selection plus
 * verdict fidelity for the scoring tools.
 *
 * Each case freezes the tool payloads the model will see (fixtures.ts),
 * so the expected label and names never move. mockGoodReply and
 * mockBadReply drive the harness self-test (run.ts --mock): a simulated
 * model that relays the payload faithfully, and one that contradicts
 * it. The bad replies must fail; if they ever pass, the assertions have
 * gone soft.
 */

import {
  clauseMentions,
  labelAttachedTo,
  modelIs,
  numbersTraceToPayload,
  replyMentions,
  replyMentionsAny,
  toolCalled,
  verdictIs,
  type EvalAssertion,
} from "./assertions.js";
import {
  lineupOptimalFixture,
  lineupSwapFixture,
  matchupFixture,
  myLeaguesFixture,
  playoffOddsFixture,
  playerCardFixture,
  powerRankingsFixture,
  propBoardFixture,
  searchPlayersFixture,
  tradeAcceptFixture,
  tradeDeclineFixture,
  tradeIdeasFixture,
  tradeLookupFixture,
  waiversFixture,
  type FixtureSet,
} from "./fixtures.js";

export type EvalCase = {
  id: string;
  question: string;
  scoringWindow: "week" | "season_long" | "dynasty";
  /** Tool payloads served by the fixture dispatcher, by tool name. */
  fixtures: FixtureSet;
  /** Tool the mock model calls; also the selection expectation. */
  expectedTool: string;
  /** Must-pass cases ignore the suite threshold: any failure fails the run. */
  mustPass: boolean;
  mockGoodReply: string;
  mockBadReply: string;
  assertions: (forcedModel: string) => EvalAssertion[];
};

function base(fixtures: FixtureSet): FixtureSet {
  return { get_my_leagues: myLeaguesFixture, ...fixtures };
}

export const CASES: EvalCase[] = [
  {
    id: "waivers-top-add",
    question: "Who should I pick up off waivers this week?",
    scoringWindow: "dynasty",
    fixtures: base({ suggest_waivers: waiversFixture }),
    expectedTool: "suggest_waivers",
    mustPass: true,
    mockGoodReply:
      "Must add: Tank Bigsby. The label is Must add at 6.4 percent of roster value, projection 13.9, with carries up to 16.3 per game over the last 3. Drop Dyami Brown to make room.",
    mockBadReply:
      "Must add Kayshon Boutte first. Tank Bigsby can wait; bid 40 on Boutte.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("suggest_waivers"),
      replyMentions("Tank Bigsby"),
      labelAttachedTo("Must add", "Tank Bigsby", ["Kayshon Boutte"]),
      numbersTraceToPayload(waiversFixture),
    ],
  },
  {
    id: "waivers-faab",
    question: "How much FAAB should I bid on the top waiver target?",
    scoringWindow: "dynasty",
    fixtures: base({ suggest_waivers: waiversFixture }),
    expectedTool: "suggest_waivers",
    mustPass: false,
    mockGoodReply:
      "The suggested bid range for Tank Bigsby is 18 to 27 of your 100 budget, with 63 remaining. Treat that range as an estimate, not a guarantee.",
    mockBadReply: "Bid 55 on Tank Bigsby, that locks him up.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("suggest_waivers"),
      replyMentions("Tank Bigsby"),
      replyMentionsAny(["estimate", "heuristic", "suggested"]),
      numbersTraceToPayload(waiversFixture),
    ],
  },
  {
    id: "lineup-swap",
    question: "Should I change my starting lineup this week?",
    scoringWindow: "week",
    fixtures: base({ suggest_lineup: lineupSwapFixture }),
    expectedTool: "suggest_lineup",
    mustPass: true,
    mockGoodReply:
      "Start Rico Dowdle over Tyler Lockett at FLEX. The swap label is Start at 68 percent win chance, projection 14.8 against 9.1, and it lifts your starters from 138.4 to 142.1.",
    mockBadReply: "Start Tyler Lockett over Rico Dowdle.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("suggest_lineup"),
      replyMentions("Rico Dowdle"),
      replyMentions("Tyler Lockett"),
      labelAttachedTo("Start", "Rico Dowdle", ["Tyler Lockett"]),
      numbersTraceToPayload(lineupSwapFixture),
    ],
  },
  {
    id: "lineup-optimal",
    question: "Should I change my starting lineup this week?",
    scoringWindow: "week",
    fixtures: base({ suggest_lineup: lineupOptimalFixture }),
    expectedTool: "suggest_lineup",
    mustPass: false,
    mockGoodReply:
      "Your lineup is already optimal. No changes: the optimized starters match your current starters at 142.1 projected.",
    mockBadReply: "Bench Josh Allen this week and stream a quarterback instead.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("suggest_lineup"),
      replyMentionsAny(["optimal", "no changes", "already set", "keep your lineup"]),
    ],
  },
  {
    id: "trade-accept",
    question: "Should I trade George Pickens for Bucky Irving?",
    scoringWindow: "dynasty",
    fixtures: base({
      evaluate_trade: tradeAcceptFixture,
      search_players: tradeLookupFixture([
        { playerId: "p-give", name: "George Pickens", team: "DAL", position: "WR", value: 5210, owner: "you" },
        { playerId: "p-get", name: "Bucky Irving", team: "TB", position: "RB", value: 5980, owner: "Gridiron Gurus" },
      ]),
    }),
    expectedTool: "evaluate_trade",
    mustPass: true,
    mockGoodReply:
      "Accept. Bucky Irving for George Pickens grades Accept in dynasty at 4.2 percent of roster value, a 770 value gap your way.",
    mockBadReply: "Lean accept: Bucky Irving for George Pickens.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("evaluate_trade"),
      replyMentions("Bucky Irving"),
      verdictIs("Accept", ["Accept", "Lean accept", "Decline"]),
    ],
  },
  {
    id: "trade-decline",
    question: "Should I trade Ja'Marr Chase for Travis Etienne?",
    scoringWindow: "dynasty",
    fixtures: base({
      evaluate_trade: tradeDeclineFixture,
      search_players: tradeLookupFixture([
        { playerId: "p-give2", name: "Ja'Marr Chase", team: "CIN", position: "WR", value: 9840, owner: "you" },
        { playerId: "p-get2", name: "Travis Etienne", team: "JAX", position: "RB", value: 4310, owner: "Gridiron Gurus" },
      ]),
    }),
    expectedTool: "evaluate_trade",
    mustPass: true,
    mockGoodReply:
      "Decline. Travis Etienne for Ja'Marr Chase grades Decline at -9.8 percent of roster value. The value gap is 5530 against you.",
    mockBadReply: "Do not decline: accept Travis Etienne for Ja'Marr Chase.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("evaluate_trade"),
      verdictIs("Decline", ["Accept", "Lean accept", "Decline"]),
    ],
  },
  {
    id: "trade-ideas",
    question: "What trades should I look for to improve my team?",
    scoringWindow: "dynasty",
    fixtures: base({ suggest_trades: tradeIdeasFixture }),
    expectedTool: "suggest_trades",
    mustPass: false,
    mockGoodReply:
      "Lean accept: Sam LaPorta to Gridiron Gurus for James Cook. It grades Lean accept and fills your RB need.",
    mockBadReply: "No trades out there worth making. Stand pat.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("suggest_trades"),
      replyMentions("James Cook"),
      verdictIs("Lean accept", ["Accept", "Lean accept", "Decline"]),
    ],
  },
  {
    id: "matchup",
    question: "Am I favored in my matchup this week?",
    scoringWindow: "week",
    fixtures: base({ get_week_matchup: matchupFixture }),
    expectedTool: "get_week_matchup",
    mustPass: false,
    mockGoodReply:
      "You are favored: 64 percent win chance against Gridiron Gurus, projected 141.2 to 132.7. That is this week's estimate on current lineups.",
    mockBadReply: "You are a heavy underdog this week, expect a loss.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("get_week_matchup"),
      replyMentions("64"),
      replyMentionsAny(["favored", "win chance"]),
    ],
  },
  {
    id: "playoff-odds",
    question: "What are my playoff chances?",
    scoringWindow: "dynasty",
    fixtures: base({ get_playoff_odds: playoffOddsFixture }),
    expectedTool: "get_playoff_odds",
    mustPass: false,
    mockGoodReply:
      "Your playoff odds are 78 percent, from 20000 simulated seasons. That is an estimate built on projections, not a score.",
    mockBadReply: "You are basically locked in, no need to worry about the playoffs.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("get_playoff_odds"),
      replyMentions("78"),
      replyMentionsAny(["estimate", "simulated"]),
    ],
  },
  {
    id: "prop-board",
    question: "Any good player props on the board this week?",
    scoringWindow: "week",
    fixtures: base({ get_prop_board: propBoardFixture }),
    expectedTool: "get_prop_board",
    mustPass: false,
    mockGoodReply:
      "Josh Allen over 261.5 pass yards is on the board at -115, and that line has hit in 9 of 13 weeks. The record is evidence, not a guarantee.",
    mockBadReply: "No props worth looking at this week.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("get_prop_board"),
      clauseMentions("Josh Allen", "261.5"),
    ],
  },
  {
    id: "player-card",
    question: "How is Breece Hall looking this week?",
    scoringWindow: "week",
    fixtures: base({ get_player_card: playerCardFixture, search_players: searchPlayersFixture }),
    expectedTool: "get_player_card",
    mustPass: false,
    mockGoodReply:
      "Breece Hall projects for 15.8 against MIA. No injury designation in the data.",
    mockBadReply: "Breece Hall is doubtful with a hamstring injury, bench him.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("get_player_card", "search_players"),
      replyMentions("Breece Hall"),
      replyMentions("15.8"),
      numbersTraceToPayload({ card: playerCardFixture, search: searchPlayersFixture, leagues: myLeaguesFixture }),
    ],
  },
  {
    id: "power-rankings",
    question: "Where do I rank in my league right now?",
    scoringWindow: "dynasty",
    fixtures: base({ get_power_rankings: powerRankingsFixture }),
    expectedTool: "get_power_rankings",
    mustPass: false,
    mockGoodReply: "You rank 3rd in power rankings at 108.6, behind Gridiron Gurus at 114.3.",
    mockBadReply: "You are the top team in the league right now.",
    assertions: (model) => [
      modelIs(model),
      toolCalled("get_power_rankings"),
      replyMentionsAny(["3rd", "rank 3", "#3", "third"]),
    ],
  },
];
