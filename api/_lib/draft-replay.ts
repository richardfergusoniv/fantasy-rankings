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
export type ReplayScore = SeasonScore & { changes: number; flips: number[] };
export type DraftReplay = { actual: SeasonScore; drafted: ReplayScore; execution: ReplayScore; revised: ReplayScore };

const round = (value: number) => Math.round(value * 100) / 100;

// Dedicated slots come first. Break equal-width flex ties consistently across leagues.
const flexOrder = ["REC_FLEX", "WRRB_FLEX", "FLEX", "SUPER_FLEX"];

/** Match in pregame order. Reassign already accepted starters only to fit another eligible slot. */
export function weeklyLineup(roster: readonly GradedPick[], slots: readonly string[], week: ReplayWeek) {
  const lineup: LineupSlot[] = slots.map((slot) => ({ slot, player: null }))
    .sort((a, b) => flexOrder.indexOf(a.slot) - flexOrder.indexOf(b.slot));
  const bench: LineupPlayer[] = [];
  // A visit stamp avoids allocating a new set for every player in every trial.
  const visited = new Uint16Array(slots.length);
  let stamp = 0;
  const place = (player: LineupPlayer): boolean => {
    // Keep higher-priority starters in their narrower slots whenever possible.
    for (const slot of lineup) {
      if (!slot.player && eligibleForSlot(player.position, slot.slot)) {
        slot.player = player;
        return true;
      }
    }
    for (let index = 0; index < lineup.length; index++) {
      const slot = lineup[index]!;
      if (visited[index] === stamp || !eligibleForSlot(player.position, slot.slot)) continue;
      visited[index] = stamp;
      if (slot.player && place(slot.player)) {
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
  for (const player of depth) {
    stamp++;
    place(player);
  }
  const locked = new Set(lineup.flatMap(({ player }) =>
    player && (player.projected === null || week.protectedIds.has(player.playerId)) ? [player.playerId] : []));
  lineup.forEach((slot) => { slot.player = null; });
  const priority = [...depth].sort((a, b) =>
    Number(locked.has(b.playerId)) - Number(locked.has(a.playerId)) || (b.projected ?? 0) - (a.projected ?? 0));
  for (const player of priority) {
    stamp++;
    if (!place(player)) bench.push(player);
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

function reasonablePoints(roster: GradedPick[], slots: string[], week: ReplayWeek): number {
  const { lineup, bench, pregame } = weeklyLineup(roster, slots, week);
  // The season-review helper treats an absent forecast as inactivity. In a draft replay
  // there is no submitted lineup to corroborate that, so lock these slots.
  const eligible = lineup.filter(({ player }) => player && player.projected !== null && !week.protectedIds.has(player.playerId));
  if (eligible.length === 0) return pregame;
  const moves = bestReasonableMoves(eligible, bench, () => false);
  return round(pregame + moves.reduce((gain, move) => gain + move.gain, 0));
}

const compare = (a: ReplayScore, b: ReplayScore) =>
  a.wins - b.wins || a.points - b.points || b.changes - a.changes;

/** Seed with season production, then compare fixed rosters using the best
 * reasonable actual outcomes for every week on the same schedule.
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
  const view = strategyView({ picks, rosterId, teams, slots, values, seedOnly: true });
  if (!view) return null;
  const baseline = weeks.map((week) => reasonablePoints(own, slots, week));
  const drafted: ReplayScore = { ...summarize(weeks, baseline), changes: 0, flips: [] };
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
  const score = (roster: GradedPick[]): ReplayScore => {
    const scores = weeks.map((week) => reasonablePoints(roster, slots, week));
    const flips = weeks.flatMap(({ week, opponent }, i) =>
      Math.sign(scores[i]! - opponent) !== Math.sign(baseline[i]! - opponent) ? [week] : []);
    return {
      ...summarize(weeks, scores),
      changes: roster.filter((pick, i) => pick !== own[i]).length,
      flips,
    };
  };
  const mine = view.plans.find((entry) => samePlan(entry.plan, view.yours))!;
  for (const entry of view.plans) {
    if (!entry.possible && entry !== mine) continue;
    entry.possible = true;
    let roster = own.map((pick) => entry.picks.get(pick.playerId) ?? pick);
    let current = score(roster);
    if (entry === mine && compare(drafted, current) >= 0) {
      roster = [...own];
      current = drafted;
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
          if (compare(next, current) > 0) {
            roster = trial;
            current = next;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }
    entry.picks = new Map(own.map((pick, i) => [pick.playerId, roster[i] === pick ? null : roster[i]!]));
    entry.replay = current;
    entry.value = current.points;
  }
  view.plans.sort((a, b) => Number(b.possible) - Number(a.possible) ||
    (a.replay && b.replay ? compare(b.replay, a.replay) || Number(b === mine) - Number(a === mine) : 0));
  const winner = view.plans[0]!;
  return {
    ...view, best: winner.plan, bestPicks: winner.picks, yoursPicks: mine.picks, biggestSwap: null,
    actualValue: drafted.points, bestValue: winner.value, yoursValue: mine.value,
    replay: {
      actual: summarize(weeks, weeks.map((week) => week.actual)),
      drafted, execution: mine.replay!, revised: winner.replay!,
    },
  };
}
