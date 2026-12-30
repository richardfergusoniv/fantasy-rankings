import type { GradedPick } from "./draft-grade.js";
import { availableAlternatives, detectPlan, ownDraftPicks, positionCap, samePlan, strategyView, type Plan, type StrategyView } from "./draft-strategy.js";
import { eligibleForSlot } from "./lineup-optimizer.js";
import { bestReasonableMoves, type LineupPlayer, type LineupSlot } from "./season-review.js";

export type ReplayWeek = {
  week: number;
  actual: number;
  opponent: number;
  players: Map<string, LineupPlayer>;
  protectedIds: Set<string>;
  inactive: Set<string>;
};

export type SeasonScore = { wins: number; losses: number; ties: number; points: number };
export type ReplayScore = { pregame: SeasonScore; best: SeasonScore; flips: number[]; bestFlips: number[] };
export type DraftReplay = { actual: SeasonScore; drafted: ReplayScore; execution: ReplayScore; revised: ReplayScore };

const round = (value: number) => Math.round(value * 100) / 100;

/** Match in pregame order. Reassign already accepted starters only to fit another eligible slot. */
export function weeklyLineup(roster: readonly GradedPick[], slots: readonly string[], week: ReplayWeek) {
  const lineup: LineupSlot[] = slots.map((slot) => ({ slot, player: null }));
  const bench: LineupPlayer[] = [];
  const place = (player: LineupPlayer, visited: Set<number>): boolean => {
    for (const [index, slot] of lineup.entries()) {
      if (visited.has(index) || !eligibleForSlot(player.position, slot.slot)) continue;
      visited.add(index);
      if (!slot.player || place(slot.player, visited)) {
        slot.player = player;
        return true;
      }
    }
    return false;
  };
  const depth = roster.flatMap(({ playerId }) => {
    const player = week.players.get(playerId);
    return player && !week.inactive.has(playerId) ? [player] : [];
  });
  // Preserve established starters and the draft depth chart where forecasts are missing.
  // Sort the remaining candidates by their pregame forecasts.
  for (const player of depth) place(player, new Set());
  const locked = new Set(lineup.flatMap(({ player }) =>
    player && (player.projected === null || week.protectedIds.has(player.playerId)) ? [player.playerId] : []));
  lineup.forEach((slot) => { slot.player = null; });
  const priority = [...depth].sort((a, b) =>
    Number(locked.has(b.playerId)) - Number(locked.has(a.playerId)) || (b.projected ?? 0) - (a.projected ?? 0));
  for (const player of priority) {
    if (!place(player, new Set())) bench.push(player);
  }
  const pregame = round(lineup.reduce((total, slot) => total + (slot.player?.points ?? 0), 0));
  return { pregame, lineup, bench };
}

function summarize(weeks: ReplayWeek[], scores: number[]): SeasonScore {
  const line = { wins: 0, losses: 0, ties: 0, points: 0 };
  scores.forEach((points, i) => {
    const opponent = weeks[i]!.opponent;
    if (points > opponent) line.wins++;
    else if (points === opponent) line.ties++;
    else line.losses++;
    line.points += points;
  });
  line.points = round(line.points);
  return line;
}

function evaluate(roster: GradedPick[], slots: string[], weeks: ReplayWeek[], baseline?: ReturnType<typeof weeklyLineup>[]) {
  const games = weeks.map((week) => weeklyLineup(roster, slots, week));
  const bestScores = (lines: typeof games) => lines.map(({ lineup, bench, pregame }, i) => {
    const eligible = lineup.filter(({ player }) => !player || player.projected !== null);
    const moves = bestReasonableMoves(eligible, bench, (id) => weeks[i]!.protectedIds.has(id));
    return round(pregame + moves.reduce((gain, move) => gain + move.gain, 0));
  });
  const changed = (scores: number[], before: number[]) => weeks.flatMap(({ week, opponent }, i) =>
    Math.sign(scores[i]! - opponent) !== Math.sign(before[i]! - opponent) ? [week] : []);
  const pregame = games.map((game) => game.pregame);
  const best = bestScores(games);
  const score: ReplayScore = {
    pregame: summarize(weeks, pregame),
    best: summarize(weeks, best),
    flips: baseline ? changed(pregame, baseline.map((game) => game.pregame)) : [],
    bestFlips: baseline ? changed(best, bestScores(baseline)) : [],
  };
  return { games, score };
}

const compare = (a: SeasonScore, b: SeasonScore) =>
  (a.wins - b.wins) * 2 + a.ties - b.ties || a.points - b.points;

/** Seed with season production, then improve each legal plan against the actual schedule.
 * Only pregame lineups drive the draft decision. The hindsight ceiling uses that same roster.
 */
export function replayStrategies(args: {
  picks: readonly GradedPick[];
  rosterId: number;
  teams: number;
  slots: readonly string[];
  weeks: ReplayWeek[];
}): StrategyView | null {
  const { picks, rosterId, teams, weeks } = args;
  const slots = args.slots.filter((slot) => !["BN", "IR", "TAXI"].includes(slot));
  if (!weeks.length || !slots.length) return null;
  const own = ownDraftPicks(picks, rosterId);
  const values = new Map(picks.map(({ playerId }) => [playerId, weeks.reduce((sum, week) =>
    sum + Math.max(0, week.players.get(playerId)?.points ?? 0), 0)]));
  const view = strategyView({ picks, rosterId, teams, slots, values });
  if (!view) return null;
  const drafted = evaluate(own, slots, weeks);
  const available = availableAlternatives(picks, rosterId, teams);
  const pools = own.map((pick) => ["QB", "RB", "WR", "TE"].includes(pick.position)
    ? [pick, ...available(pick).filter((candidate) => candidate.name)] : [pick]);
  const caps = new Map(["QB", "TE"].map((position) => [position,
    Math.max(positionCap(position, slots), own.filter((pick) => pick.position === position).length)]));
  const legal = (roster: GradedPick[], plan: Plan) => {
    if (new Set(roster.map((pick) => pick.playerId)).size !== roster.length) return false;
    for (const [position, cap] of caps) {
      if (roster.filter((pick) => pick.position === position).length > cap) return false;
    }
    const detected = detectPlan(roster.map((pick, i) => ({ ...pick, pickNo: own[i]!.pickNo })), teams);
    return samePlan(detected, plan);
  };
  const score = (roster: GradedPick[]) => summarize(weeks, weeks.map((week) => weeklyLineup(roster, slots, week).pregame));
  const mine = view.plans.find((entry) => samePlan(entry.plan, view.yours))!;
  for (const entry of view.plans) {
    if (!entry.possible && entry !== mine) continue;
    entry.possible = true;
    let roster = own.map((pick) => entry.picks.get(pick.playerId) ?? pick);
    let current = score(roster);
    if (entry === mine && compare(drafted.score.pregame, current) >= 0) {
      roster = [...own];
      current = drafted.score.pregame;
    }
    // Two passes allow a later replacement to free a shared candidate at an earlier pick.
    for (let pass = 0; pass < 2; pass++) {
      let changed = false;
      for (const [i, pool] of pools.entries()) {
        for (const candidate of pool) {
          if (candidate === roster[i]) continue;
          const trial = [...roster];
          trial[i] = candidate;
          if (!legal(trial, entry.plan)) continue;
          const next = score(trial);
          const delta = compare(next, current);
          if (delta > 0 || (delta === 0 && candidate === own[i])) {
            roster = trial;
            current = next;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    entry.picks = new Map(own.map((pick, i) => [pick.playerId, roster[i] === pick ? null : roster[i]!]));
    entry.replay = evaluate(roster, slots, weeks, drafted.games).score;
    entry.value = current.points;
  }
  view.plans.sort((a, b) => Number(b.possible) - Number(a.possible) ||
    (a.replay && b.replay ? compare(b.replay.pregame, a.replay.pregame) || Number(b === mine) - Number(a === mine) : 0));
  const winner = view.plans[0]!;
  return {
    ...view, best: winner.plan, bestPicks: winner.picks, yoursPicks: mine.picks, biggestSwap: null,
    actualValue: drafted.score.pregame.points, bestValue: winner.value, yoursValue: mine.value,
    replay: {
      actual: summarize(weeks, weeks.map((week) => week.actual)),
      drafted: drafted.score, execution: mine.replay!, revised: winner.replay!,
    },
  };
}
