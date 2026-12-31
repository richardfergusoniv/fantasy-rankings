import { liveForecastPoints, optimizeLineup, sumLiveForecast } from "../../../api/_lib/lineup-optimizer";
import { teamOutlook, winPercent, winProbability } from "./win-probability";
import type { League, RosterPlayer } from "../dashboard-types";

export type LineupSwap = {
  /** Destination row for playerIn. A retained starter may move to the row of playerOut. */
  slotIndex: number;
  slot: string;
  playerIn: RosterPlayer;
  playerOut: RosterPlayer;
  /** Points the swap adds, using the live-aware forecast the Matchup totals use. */
  gain: number;
};

/** A starter who stays in the lineup but changes slot (for example from FLEX to WR) so the swaps can be carried out. */
export type LineupSlotMove = { player: RosterPlayer; from: string; to: string };

export type LineupAssistantAnswer = {
  swaps: LineupSwap[];
  /** Slot changes for players who stay in the lineup; do these along with the swaps. */
  slotMoves: LineupSlotMove[];
  /** Starters removed without a corresponding incoming player. */
  adjustments: Array<{ slot: string; player: RosterPlayer; gain: number }>;
  /** Duplicate starters invalidate the comparison even when their points cancel out. */
  invalidForecast: boolean;
  /** Displayed difference the listed moves cannot explain on an invalid lineup. */
  unexplained: number;
  /** Difference from rounding each component and each team total separately. */
  rounding: number;
  /** Optimized minus current, including any unexplained forecast difference. */
  gain: number;
  /** Your win chance in percent before and after the changes; null without a valid matchup. */
  winBefore: number | null;
  winAfter: number | null;
};

/**
 * A lineup that gains less than this isn't worth telling the user to change.
 * The Monitor summary flags bench upgrades against this same bar, so the two
 * surfaces never disagree about whether a lineup needs a change.
 */
export const MIN_SWAP_GAIN = 1.5;

// Match formatPoints, including its toFixed rounding at half-cent boundaries.
const hundredths = (points: number) => Math.round(Number(points.toFixed(2)) * 100) || 0;

export function hasDuplicateStarters(starters: RosterPlayer[]): boolean {
  const ids = starters.map((player) => player.playerId).filter((id) => id !== "0");
  return new Set(ids).size !== ids.length;
}

/**
 * The lineup moves the Assistant recommends: who comes into the lineup and who
 * goes out to the bench. A player the optimizer only shifts between slots (a
 * starter moving into FLEX) is not a move, so the list is the real
 * substitutions: following it gives the optimized lineup and its points gain.
 * Returns null when no move is worth making. Locked players never move.
 */
export function lineupAssistantAnswer(league: Pick<League, "starters" | "bench" | "opponentTeam">, now = Date.now()): LineupAssistantAnswer | null {
  const optimized = optimizeLineup(league.starters, league.bench, now);
  const points = (player: RosterPlayer | null) => (player ? liveForecastPoints(player, now) ?? 0 : 0);
  const currentIds = new Set(league.starters.map((player) => player.playerId));
  const destinations = new Map(optimized.starters.map((player, index) => [player.playerId, index]));
  const pairs: Array<{ playerIn: RosterPlayer; playerOut: RosterPlayer }> = [];
  const ins: RosterPlayer[] = [];
  const outs: RosterPlayer[] = [];
  optimized.starters.forEach((playerIn, index) => {
    if (playerIn.playerId === "0" || currentIds.has(playerIn.playerId)) return;
    // Follow retained starters to the row vacated by this substitution. Empty
    // rows share ID "0", so preserve the exact row before sorting by points.
    let row = league.starters[index];
    const visited = new Set<number>();
    while (row && row.playerId !== "0") {
      const next = destinations.get(row.playerId);
      if (next === undefined) break;
      if (visited.has(next)) return;
      visited.add(next);
      row = league.starters[next];
    }
    if (!row) return;
    if (row.playerId === "0") pairs.push({ playerIn, playerOut: row });
    else {
      ins.push(playerIn);
      outs.push(row);
    }
  });
  // Pair each incoming player with an outgoing one who can really be replaced by him: the same
  // position first (best in for worst out), then whoever is left (a FLEX slot takes any skill position).
  const byPoints = (a: RosterPlayer, b: RosterPlayer) => points(b) - points(a);
  const remainingIns = [...ins].sort(byPoints);
  const remainingOuts = [...outs].sort((a, b) => -byPoints(a, b));
  for (const playerIn of [...remainingIns]) {
    const matchIndex = remainingOuts.findIndex((candidate) => candidate.playerId !== "0" && candidate.position === playerIn.position);
    if (matchIndex < 0) continue;
    pairs.push({ playerIn, playerOut: remainingOuts[matchIndex]! });
    remainingOuts.splice(matchIndex, 1);
    remainingIns.splice(remainingIns.indexOf(playerIn), 1);
  }
  for (const playerIn of remainingIns) {
    const playerOut = remainingOuts.shift();
    if (playerOut) pairs.push({ playerIn, playerOut });
  }
  const swaps: LineupSwap[] = pairs.map(({ playerIn, playerOut }) => {
    const slotIndex = destinations.get(playerIn.playerId)!;
    const slotPlayer = league.starters[slotIndex] ?? playerOut;
    return {
      slotIndex,
      slot: (slotPlayer.lineupSlot ?? slotPlayer.position).replace("_", " "),
      playerIn,
      playerOut,
      gain: hundredths(points(playerIn) - points(playerOut)) / 100,
    };
  });
  // Players who stay starters but sit in a different slot in the best lineup (a FLEX starter moving up to WR).
  const slotName = (index: number) => {
    const slotPlayer = league.starters[index];
    return slotPlayer ? (slotPlayer.lineupSlot ?? slotPlayer.position).replace("_", " ") : "";
  };
  const slotMoves: LineupSlotMove[] = [];
  optimized.starters.forEach((player, newIndex) => {
    if (player.playerId === "0") return;
    const oldIndex = league.starters.findIndex((candidate) => candidate.playerId === player.playerId);
    if (oldIndex < 0 || oldIndex === newIndex || slotName(oldIndex) === slotName(newIndex)) return;
    slotMoves.push({ player, from: slotName(oldIndex), to: slotName(newIndex) });
  });
  const total = sumLiveForecast(optimized.starters, now) ?? 0;
  const before = sumLiveForecast(league.starters, now) ?? 0;
  // Monitor compares the unrounded improvement to the same threshold.
  if (swaps.length === 0 || total - before < MIN_SWAP_GAIN) return null;

  // A retained starter can displace an unavailable player and leave a vacancy
  // elsewhere. That loss belongs to neither the incoming player nor a slot move.
  const replaced = new Set(swaps.map((swap) => swap.playerOut.playerId));
  const adjustments = league.starters.flatMap((player, index) => {
    if (player.playerId === "0" || destinations.has(player.playerId) || replaced.has(player.playerId)) return [];
    return [{ slot: slotName(index), player, gain: hundredths(-points(player)) / 100 }];
  });
  // Reconcile before display rounding. A duplicated starter, for instance,
  // changes the forecast without being part of any real substitution.
  const rawSwaps = swaps.reduce((sum, swap) => sum + points(swap.playerIn) - points(swap.playerOut), 0);
  const rawRemovals = adjustments.reduce((sum, item) => sum + points(item.player), 0);
  // sumLiveForecast rounds each lineup to four decimals. Use the source
  // forecasts here so that rounding alone cannot flag a valid lineup.
  const rawTotal = (players: RosterPlayer[]) => players.reduce((sum, player) => sum + points(player), 0);
  const rawDifference = rawTotal(optimized.starters) - rawTotal(league.starters);
  const invalidForecast = hasDuplicateStarters(league.starters) || hasDuplicateStarters(optimized.starters)
    || Number((rawDifference - rawSwaps + rawRemovals).toFixed(4)) !== 0;
  const gainHundredths = hundredths(total) - hundredths(before);
  const componentHundredths = [...swaps, ...adjustments].reduce((sum, item) => sum + hundredths(item.gain), 0);

  // Only a valid lineup can attribute the remaining displayed cents to rounding.
  const residual = (gainHundredths - componentHundredths) / 100;
  const opponent = league.opponentTeam?.starters;
  const theirs = !invalidForecast && opponent && !hasDuplicateStarters(opponent) ? teamOutlook(opponent, now) : null;
  const winOf = (starters: RosterPlayer[]) => {
    const mine = teamOutlook(starters, now);
    return mine && theirs ? winPercent(winProbability(mine, theirs)) : null;
  };
  return {
    swaps: swaps.sort((a, b) => b.gain - a.gain),
    slotMoves,
    adjustments,
    invalidForecast,
    unexplained: invalidForecast ? residual : 0,
    rounding: invalidForecast ? 0 : residual,
    gain: gainHundredths / 100,
    winBefore: winOf(league.starters),
    winAfter: winOf(optimized.starters),
  };
}
