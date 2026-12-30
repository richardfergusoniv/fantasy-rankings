import { eligibleForSlot } from "./lineup-optimizer.js";
import type { bestPickup, LineupPlayer, LineupSlot, PickupCandidate, ReviewPickup } from "./season-review.js";
import type { Claim } from "./review-waivers.js";

const SKILL = new Set(["QB", "RB", "WR", "TE"]);
const MIN_STASH_PROJECTION = 8;
// Bound cold stat-line requests to the strongest projected candidates.
const CANDIDATES_PER_POSITION = 3;

export type ReplayWeek = {
  week: number;
  lineup: LineupSlot[];
  roster: LineupPlayer[];
  isProtected: (id: string) => boolean;
  /** Projection for this week. Points are filled in only after the pregame filter. */
  player: (id: string) => LineupPlayer;
  room: number;
  /** Players required for an actual transaction the replay preserves. */
  committed: ReadonlySet<string>;
};

export type WaiverStart = {
  week: number;
  slot: string;
  over: LineupPlayer | null;
  player: LineupPlayer;
  gain: number;
};

export type ReplayPickup = {
  week: number;
  add: LineupPlayer;
  drop: LineupPlayer | null;
  claim: Claim | null;
  points: number;
  dropPointsLost: number;
  losses: Array<{ week: number; points: number }>;
  starts: WaiverStart[];
};

type WeekState = { lineup: LineupSlot[]; used: Set<number>; removed: Set<string>; held: Set<string>; occupied: number; delta: number };

export type ReplayResult = {
  winPercentage: number;
  seed: number;
  playoffRound: number;
  scoringWeeks: ReadonlySet<number>;
};

function compareResults(a: ReplayResult, b: ReplayResult) {
  return a.winPercentage - b.winPercentage || b.seed - a.seed || a.playoffRound - b.playoffRound;
}

export class WaiverReplay {
  private readonly weeks: readonly ReplayWeek[];
  private readonly state = new Map<number, WeekState>();
  readonly pickups: ReplayPickup[] = [];
  spent = 0;
  lastPriorityUsed = 0;

  constructor(
    weeks: readonly ReplayWeek[],
    private readonly pointsOf: (id: string, week: number) => Promise<number | null>,
    private readonly select: typeof bestPickup,
    private readonly evaluate: (delta: (week: number) => number) => ReplayResult,
  ) {
    this.weeks = weeks;
    for (const week of weeks) {
      this.state.set(week.week, { lineup: week.lineup, used: new Set(), removed: new Set(), held: new Set(), occupied: 0, delta: 0 });
    }
  }

  points(week: number) {
    return this.state.get(week)?.delta ?? 0;
  }

  async addForWeek(week: ReplayWeek, available: readonly PickupCandidate[], claims: ReadonlyMap<string, Claim>): Promise<ReplayPickup | null> {
    const state = this.state.get(week.week)!;
    const active = new Set(state.lineup.map(({ player }) => player?.playerId));
    const openSpot = week.room > state.occupied;
    const orderedDrops = week.roster
      .filter((player) => !state.removed.has(player.playerId) && !week.committed.has(player.playerId)
        && !week.isProtected(player.playerId) && (player.projected !== null || player.confirmedInactive))
      .sort((a, b) => Number(active.has(a.playerId)) - Number(active.has(b.playerId))
        || (a.projected ?? 0) - (b.projected ?? 0) || a.playerId.localeCompare(b.playerId));

    const byPosition = new Map<string, Array<{ candidate: PickupCandidate; edge: number }>>();
    for (const candidate of available) {
      if (!SKILL.has(candidate.position) || state.held.has(candidate.playerId) || !week.lineup.some(({ slot }) => eligibleForSlot(candidate.position, slot))) continue;
      if (state.removed.has(candidate.playerId)) continue;
      const edge = this.choice(week, state, candidate)?.edge ?? 0;
      const drop = orderedDrops.find((p) => p.position === candidate.position);
      const stash = (candidate.projected ?? 0) >= MIN_STASH_PROJECTION
        && (openSpot || (drop && !active.has(drop.playerId)
          && (candidate.projected ?? 0) > (drop.projected ?? 0)));
      if (edge <= 0 && !stash) continue;
      const group = byPosition.get(candidate.position) ?? [];
      group.push({ candidate, edge });
      byPosition.set(candidate.position, group);
    }
    const shortlist = [...byPosition.values()].flatMap((group) => group
      .sort((a, b) => b.edge - a.edge || (b.candidate.projected ?? 0) - (a.candidate.projected ?? 0) || a.candidate.playerId.localeCompare(b.candidate.playerId))
      .slice(0, CANDIDATES_PER_POSITION).map(({ candidate }) => candidate));
    if (!shortlist.length) return null;
    const baseline = this.evaluate((when) => this.points(when));
    const trials = (await Promise.all(shortlist.map(async (candidate) => {
      const drop = openSpot ? null : orderedDrops.find((player) => !active.has(player.playerId)
        ? (candidate.projected ?? 0) > (player.projected ?? 0)
        : player.position === candidate.position && this.choice(week, state, candidate, player) !== null);
      if (!openSpot && !drop) return null;
      return this.trial(week, candidate, drop ?? null, claims.get(candidate.playerId) ?? null);
    }))).filter((trial) => trial !== null);
    // Compare the complete record first. A big score in an already decided
    // game cannot compensate for a loss caused by the drop elsewhere.
    const best = trials.filter(({ result, pickup }) => {
      const change = compareResults(result, baseline);
      return change > 0 || (change === 0 && pickup.points >= 1);
    }).sort((a, b) => compareResults(b.result, a.result) || b.pickup.points - a.pickup.points
      || (a.pickup.claim?.bid ?? -1) - (b.pickup.claim?.bid ?? -1)
      || (b.pickup.add.projected ?? 0) - (a.pickup.add.projected ?? 0))[0];
    if (!best) return null;
    for (const [when, update] of best.updates) this.state.set(when, update);
    this.pickups.push(best.pickup);
    if (best.pickup.claim?.priority === "rolling") this.lastPriorityUsed = week.week;
    if (best.pickup.claim?.bid != null) this.spent += best.pickup.claim.bid + 1;
    return best.pickup;
  }

  /** Lineup legality is evaluated on pregame projections before actual points. */
  private choice(week: ReplayWeek, state: Pick<WeekState, "lineup" | "used">, candidate: PickupCandidate, over?: LineupPlayer) {
    const lineup = state.lineup.map((entry, index) => (
      state.used.has(index) || (over && entry.player?.playerId !== over.playerId) ? { ...entry, slot: "" } : entry
    ));
    return this.select(lineup, [candidate], week.isProtected, (slot) => !!slot);
  }

  private async trial(week: ReplayWeek, candidate: PickupCandidate, drop: LineupPlayer | null, claim: Claim | null) {
    const pickup: ReplayPickup = { week: week.week, add: candidate, drop, claim, points: 0, dropPointsLost: 0, losses: [], starts: [] };
    const updates = new Map<number, WeekState>();
    for (const frame of this.weeks) {
      if (frame.week < week.week) continue;
      // Stop at the first gap, actual acquisition, or loss of this roster spot.
      if (frame.week !== week.week + updates.size) break;
      if (frame.roster.some((p) => p.playerId === candidate.playerId)) {
        // If the real team later acquired this player, a prior drop cannot
        // silently reappear on the replay roster.
        if (drop && frame.roster.some((p) => p.playerId === drop.playerId)) return null;
        break;
      }
      if (drop && !frame.roster.some((player) => player.playerId === drop.playerId)) break;
      const state = this.state.get(frame.week)!;
      if (drop && (state.removed.has(drop.playerId) || frame.committed.has(drop.playerId))) return null;
      if (!drop && frame.room <= state.occupied) break;
      if (state.held.has(candidate.playerId)) return null;
      const held = new Set(state.held).add(candidate.playerId);
      const occupied = state.occupied + (drop ? 0 : 1);
      const lineup = [...state.lineup];
      const used = new Set(state.used);
      const removed = new Set(state.removed);
      const droppedIndex = drop ? lineup.findIndex(({ player }) => player?.playerId === drop.playerId) : -1;
      let delta = 0;
      if (drop) removed.add(drop.playerId);
      if (droppedIndex >= 0) {
        const { slot, player } = lineup[droppedIndex]!;
        const starters = new Set(lineup.map((entry) => entry.player?.playerId));
        const fallback = frame.roster
          .filter((p) => !starters.has(p.playerId) && !removed.has(p.playerId) && !p.confirmedInactive
            && p.projected !== null && eligibleForSlot(p.position, slot))
          .sort((a, b) => (b.projected ?? 0) - (a.projected ?? 0) || a.playerId.localeCompare(b.playerId))[0] ?? null;
        lineup[droppedIndex] = { slot, player: fallback };
        delta = (fallback?.points ?? 0) - (player?.points ?? 0);
        if (delta < 0) {
          pickup.losses.push({ week: frame.week, points: -delta });
        }
      }
      const projected = { ...frame.player(candidate.playerId), kind: candidate.kind, bid: candidate.bid };
      const start = this.choice(frame, { lineup, used }, projected);
      if (start) {
        const points = await this.pointsOf(candidate.playerId, frame.week);
        if (points === null) return null;
        const over = lineup[start.slotIndex]!;
        const gain = points - (over.player?.points ?? 0);
        if (gain > 0) {
          const player = { ...projected, points };
          lineup[start.slotIndex] = { slot: over.slot, player };
          used.add(start.slotIndex);
          pickup.starts.push({ week: frame.week, slot: over.slot, over: over.player, player, gain });
          delta += gain;
        }
      }
      updates.set(frame.week, { lineup, used, removed, occupied, held, delta: state.delta + delta });
    }
    if (!pickup.starts.length) return null;
    if (pickup.starts[0]!.week !== week.week && (candidate.projected ?? 0) < MIN_STASH_PROJECTION) return null;
    const result = this.evaluate((when) => updates.get(when)?.delta ?? this.points(when));
    // Byes and consolation scores cannot earn a claim or inflate its return.
    pickup.starts = pickup.starts.filter((start) => result.scoringWeeks.has(start.week));
    if (!pickup.starts.length || !result.scoringWeeks.has(week.week)) return null;
    pickup.losses = pickup.losses.filter((loss) => result.scoringWeeks.has(loss.week));
    pickup.dropPointsLost = pickup.losses.reduce((sum, loss) => sum + loss.points, 0);
    for (const [when, update] of updates) {
      if (result.scoringWeeks.has(when)) pickup.points += update.delta - this.points(when);
    }
    pickup.points = Math.round(pickup.points * 100) / 100;
    return { pickup, updates, result };
  }
}

export function acquisitionDisplay(pickup: ReplayPickup): ReviewPickup {
  const first = pickup.starts[0]!;
  return {
    kind: pickup.claim ? "claim" : "free-agent",
    slot: first.slot,
    add: first.week === pickup.week ? first.player : pickup.add,
    over: first.over ?? { playerId: "0", position: first.slot, name: "Empty slot", projected: null, points: 0 },
    gain: pickup.points,
    bid: pickup.claim?.bid ?? null,
    budgetLeft: pickup.claim?.budgetLeft ?? null,
    priority: pickup.claim?.priority ?? null,
    drop: pickup.drop,
    dropPointsLost: pickup.dropPointsLost,
    starts: pickup.starts.map(({ week, gain }) => ({ week, gain })),
  };
}
