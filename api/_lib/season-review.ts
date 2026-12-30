/**
 * Season review: for each played week, which reasonable start/sit calls would
 * have scored more, whether that flips the result, and what the corrected weeks
 * do to the standings and the playoff bracket. Splits each loss into what the
 * manager controlled (a reasonable move wins it) and what he did not (his
 * starters ran under their projection, the opponent ran over, or he was simply
 * projected to lose).
 *
 * "Reasonable" uses only what was known before kickoff: Sleeper's projection
 * for that week, scored in the league's rules. The outcome uses the points the
 * players actually scored (`players_points` on the week's matchup rows).
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { badRequest, forbidden, internalError, json, unauthorized } from "./api-utils.js";
import { resolveSleeperUserId } from "./auth.js";
import { readUserDashboardCache } from "./dashboard-build.js";
import type { Dashboard } from "./dashboard-schemas.js";
import { db, schema } from "./db.js";
import { DEFAULT_LAST_REGULAR_WEEK, defaultFetchWeek, type SleeperMatchupRow } from "./league-schedule.js";
import { eligibleForSlot } from "./lineup-optimizer.js";
import { loadNflPlayersMap } from "./nfl-players-cache.js";
import { projectedPlayerPoints } from "./projected-standings.js";
import { byeWeeksByTeam } from "./ros.js";
import { canonicalTeam, fetchJson, loadSleeperPlayerWeeklySeason, SLEEPER_BASE, sleeperActualStats, withDeadline, type SleeperPlayer } from "./sleeper.js";
import { loadWeekProjections, type WeekProjections } from "./sleeper-week-projections.js";
import { readNflState } from "./user-leagues.js";
import { scoreActualPlayerStats } from "./fantasy-scoring.js";
import { decodeSourceCachePayload, encodeSourceCachePayload } from "./source-cache-payload.js";
import { viewerBelongsToLeague } from "./viewer-league-access.js";

import { waiverWindow, type SleeperWaiverTransaction } from "./review-waivers.js";
import { acquisitionDisplay, WaiverReplay, type ReplayWeek } from "./review-waiver-replay.js";

export { faabRemaining } from "./review-waivers.js";
export type { SleeperWaiverTransaction } from "./review-waivers.js";

type League = Dashboard["leagues"][number];

// --- Rule constants -------------------------------------------------------

/** A bench player is a close call when his projection trailed the starter's by no more than this many points... */
export const CLOSE_CALL_POINTS = 3;
/** ...or by this share of the starter's projection, whichever is larger. */
export const CLOSE_CALL_SHARE = 0.25;
/** A starter projected this high is never benched for a player projected lower. */
export const SURE_START_PROJECTION = 12;
/** How many players at each position count as top tier (never benched). Kickers and defenses are never protected. */
export const PROTECTED_TIER: Readonly<Record<string, number>> = { QB: 10, RB: 18, WR: 18, TE: 6 };
/** A player protected in any of this many previous weeks stays protected. */
export const PROTECTED_MEMORY_WEEKS = 4;
/** Games needed before season points per game can protect a player. */
export const PROTECTED_MIN_GAMES = 3;
/** Minimum improvement for a waiver recommendation. */
export const MIN_MOVE_GAIN = 1;
/** A set lineup this far under its projection (share) counts as a bust; an opponent this far over counts as a boom. */
export const SWING_SHARE = 0.1;
/** A lineup projected within this many points of the opponent's counts as projected to win for the bust tag. */
export const PROJECTED_TOSSUP_POINTS = 5;
/** A protected starter scoring this share or less of his projection is a letdown. */
export const LETDOWN_SHARE = 0.6;
/** Verdict thresholds on the fixable share of losses. */
export const VERDICT_MANAGER_SHARE = 0.5;
export const VERDICT_UNLUCKY_SHARE = 0.25;

// --- Types ----------------------------------------------------------------

export type ReviewPlayer = { playerId: string; name: string; position: string; projected: number | null; points: number };
export type ReviewMove = { kind: "start-sit" | "inactive"; slot: string; sit: ReviewPlayer; start: ReviewPlayer; gain: number };
/** `fixable`: a reasonable start/sit wins it. `pickup`: it also takes a waiver add that was there for the taking. */
export type LossCause = "unknown" | "fixable" | "pickup" | "busted" | "opponent" | "outmatched";
/**
 * A waiver add the team could have made and started. `free-agent`: on no roster
 * that week. `claim`: another team won him on waivers and this team could
 * have beaten their bid or moved ahead on priority.
 */
export type ReviewPickup = {
  kind: "free-agent" | "claim";
  slot: string;
  add: ReviewPlayer;
  over: ReviewPlayer;
  gain: number;
  /** The winning bid and this team's budget at the time; null for a free agent. */
  bid: number | null;
  budgetLeft: number | null;
  priority?: "rolling" | "reverse_standings" | null;
  drop?: ReviewPlayer | null;
  dropPointsLost?: number;
  starts?: Array<{ week: number; gain: number }>;
};
export type SeedClass = "bye" | "in" | "out";
export type GameResult = "W" | "L" | "T";

export type ReviewWeek = {
  week: number;
  /** Regular season, a winners-bracket game, or a consolation game (kept out of the totals). */
  stage: "regular" | "playoff" | "consolation";
  status: "ok" | "unavailable";
  opponentRosterId: number | null;
  opponentName: string | null;
  points: number;
  projected: number;
  opponentPoints: number | null;
  opponentProjected: number | null;
  result: GameResult | null;
  /** Result against the league median that week; null outside median leagues. */
  /** In a median league every regular-season week is a second game, against the league's median score. */
  medianPoints: number | null;
  medianResult: GameResult | null;
  /** Why the median game was lost, judged like any other loss; null when it was not lost. */
  medianCause: LossCause | null;
  bestPoints: number;
  bestResult: GameResult | null;
  bestMedianResult: GameResult | null;
  /** The skill-position acquisition made this week, including its later starts. */
  pickup: ReviewPickup | null;
  /** Kicker and defense adds, listed for interest and kept out of every total. */
  streaming: ReviewPickup[];
  /** Best reasonable lineup with the simulated roster, including drops. */
  pickupPoints: number;
  dropLosses?: Array<{ name: string; points: number }>;
  retainedStarts?: Array<{ player: ReviewPlayer; acquiredWeek: number; gain: number }>;
  pickupResult: GameResult | null;
  /** The median game with the pickup made; null outside a median league. */
  pickupMedianResult: GameResult | null;
  cause: LossCause | null;
  /** The seed class a win here alone would have reached, when it is better than the real one. */
  pivotal: SeedClass | null;
  moves: ReviewMove[];
  letdowns: ReviewPlayer[];
};

export type SeasonLine = { wins: number; losses: number; ties: number; pointsFor: number; seed: number; seedClass: SeedClass };
export type StandingsLine = SeasonLine & { rosterId: number; teamName: string; isPicked: boolean };
export type BracketGame = {
  round: number;
  weeks: number[];
  opponentRosterId: number | null;
  opponentName: string | null;
  points: number | null;
  opponentPoints: number | null;
  result: "W" | "L" | "pending";
};
/** `rounds` is the whole bracket's round count, so a round can be named even when the team's path ends early. */
export type BracketPath = { games: BracketGame[]; rounds: number; champion: boolean; madePlayoffs: boolean; bye: boolean };

export type SeasonReview = {
  leagueId: string;
  season: number;
  rosterId: number;
  teamName: string;
  teams: Array<{ rosterId: number; teamName: string; isUser: boolean }>;
  throughWeek: number;
  missingWeeks: number[];
  statusLoadFailed?: boolean;
  /** True when waiver bids or a pickup's stat line failed to load, so pickups may be missing. Such a review is not stored. */
  waiversIncomplete: boolean;
  medianMatchup: boolean;
  /** `fixable` counts losses a start/sit call or a pickup wins; `fixableByPickup` is the part that needs the pickup. */
  verdict: { label: "manager" | "unlucky" | "mixed" | "incomplete"; losses: number; fixable: number; fixableByPickup: number; pivotalLosses: number; pivotalFixable: number };
  totals: {
    startSitLeft: number;
    pickupsLeft: number;
    winsLeft: number;
    lineupVsProjection: number;
    lineupVsProjectionInLosses: number;
    opponentsVsProjection: number;
    allPlay: { wins: number; losses: number; ties: number };
    causes: Record<LossCause, number>;
  };
  weeks: ReviewWeek[];
  outcome: {
    actual: SeasonLine;
    corrected: SeasonLine;
    standings: StandingsLine[];
    correctedStandings: StandingsLine[];
    /** Null when the bracket cannot be replayed; `bracketReason` says why. */
    actualBracket: BracketPath | null;
    correctedBracket: BracketPath | null;
    bracketReason: "divisions" | "no-playoffs" | "unmapped" | "unavailable" | null;
  };
};

// --- Start/sit rules ------------------------------------------------------

export type LineupPlayer = { confirmedInactive?: boolean; playerId: string; position: string; name: string; projected: number | null; points: number };
export type LineupSlot = { slot: string; player: LineupPlayer | null };

/** Whether a bench player may reasonably have started over this starter in this slot. */
export function swapKind(
  slot: string,
  starter: LineupPlayer | null,
  bench: LineupPlayer,
  isProtected: (playerId: string) => boolean,
): ReviewMove["kind"] | null {
  if (!eligibleForSlot(bench.position, slot)) return null;
  if (bench.confirmedInactive || bench.projected === null || bench.projected <= 0) return null;
  if (!starter || starter.confirmedInactive) return "inactive";
  // A gap in historical coverage says nothing about whether the player was out.
  if (starter.projected === null || starter.projected <= 0) return null;
  if (isProtected(starter.playerId)) return null;
  if (starter.projected >= SURE_START_PROJECTION && bench.projected < starter.projected) return null;
  const gap = starter.projected - bench.projected;
  return gap <= Math.max(CLOSE_CALL_POINTS, CLOSE_CALL_SHARE * starter.projected) ? "start-sit" : null;
}

/**
 * The swaps that add the most actual points, each starter and bench player used
 * at most once. A swap is one bench player taking one starter's slot; chains
 * through a flex slot are not built, so the lineup stays one a manager would set.
 */
export function bestReasonableMoves(
  lineup: readonly LineupSlot[],
  bench: readonly LineupPlayer[],
  isProtected: (playerId: string) => boolean,
): ReviewMove[] {
  const slots = lineup.length;
  // best[mask] = most points gained using the bench players seen so far, with `mask` starters replaced.
  let best = new Map<number, { gain: number; moves: ReviewMove[] }>([[0, { gain: 0, moves: [] }]]);
  const used = new Set(lineup.map(({ player }) => player?.playerId));
  for (const candidate of bench) {
    if (used.has(candidate.playerId)) continue;
    used.add(candidate.playerId);
    const next = new Map(best);
    for (const [mask, state] of best) {
      for (let i = 0; i < slots; i += 1) {
        if (mask & (1 << i)) continue;
        const { slot, player } = lineup[i]!;
        const kind = swapKind(slot, player, candidate, isProtected);
        if (!kind) continue;
        // A fractional improvement can decide a matchup or a standings tiebreaker.
        const gain = round2(candidate.points - (player?.points ?? 0));
        if (gain <= 0) continue;
        const key = mask | (1 << i);
        const total = state.gain + gain;
        if (total > (next.get(key)?.gain ?? -Infinity)) {
          next.set(key, {
            gain: total,
            moves: [...state.moves, {
              kind,
              slot,
              sit: toReviewPlayer(player ?? { playerId: "0", position: slot, name: "Empty slot", projected: null, points: 0 }),
              start: toReviewPlayer(candidate),
              gain,
            }],
          });
        }
      }
    }
    best = next;
  }
  let top = { gain: 0, moves: [] as ReviewMove[] };
  for (const state of best.values()) if (state.gain > top.gain) top = state;
  return [...top.moves].sort((a, b) => b.gain - a.gain);
}

function toReviewPlayer(player: LineupPlayer): ReviewPlayer {
  return { playerId: player.playerId, name: player.name, position: player.position, projected: player.projected === null ? null : round2(player.projected), points: round2(player.points) };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// --- Waiver pickups -------------------------------------------------------

export type PickupCandidate = LineupPlayer & { kind: ReviewPickup["kind"]; bid: number | null };

/**
 * The add a manager had the best reason to make: the available player whose
 * projection beat a starter's by the most. Decided on projections alone, so the
 * pick is never "whoever happened to score". Use the same availability and starter protections
 * as bench swaps before comparing projected upgrades.
 */
export function bestPickup(
  lineup: readonly LineupSlot[],
  candidates: readonly PickupCandidate[],
  isProtected: (playerId: string) => boolean,
  slotFilter: (slot: string) => boolean,
): { slotIndex: number; candidate: PickupCandidate; edge: number } | null {
  let best: { slotIndex: number; candidate: PickupCandidate; edge: number } | null = null;
  lineup.forEach(({ slot, player }, slotIndex) => {
    if (!slotFilter(slot)) return;
    const starterProjected = player?.confirmedInactive ? 0 : player?.projected ?? 0;
    for (const candidate of candidates) {
      if (!swapKind(slot, player, candidate, isProtected)) continue;
      if (candidate.projected === null || candidate.projected <= starterProjected) continue;
      const edge = candidate.projected - starterProjected;
      // A free agent costs nothing, so he wins a tie with a player who had to be bid on.
      if (!best || edge > best.edge || (edge === best.edge && candidate.kind === "free-agent" && best.candidate.kind === "claim")) {
        best = { slotIndex, candidate, edge };
      }
    }
  });
  return best;
}

const STREAMING_SLOTS = new Set(["K", "DEF"]);

// --- Loss cause, verdict --------------------------------------------------

export function lossCause(args: { incomplete?: boolean; points: number; projected: number; bestPoints: number; pickupPoints?: number; opponentPoints: number; opponentProjected: number }): LossCause {
  const { points, projected, bestPoints, opponentPoints, opponentProjected } = args;
  if (bestPoints > opponentPoints) return "fixable";
  if ((args.pickupPoints ?? bestPoints) > opponentPoints) return "pickup";
  if (args.incomplete) return "unknown";
  if (projected >= opponentProjected - PROJECTED_TOSSUP_POINTS && points <= (1 - SWING_SHARE) * projected) return "busted";
  if (opponentPoints >= (1 + SWING_SHARE) * opponentProjected && points > opponentProjected) return "opponent";
  return "outmatched";
}

export function verdictLabel(losses: number, fixable: number, pivotalLosses: number, pivotalFixable: number): SeasonReview["verdict"]["label"] {
  if (losses === 0) return "unlucky";
  const share = fixable / losses;
  const pivotalShare = pivotalLosses > 0 ? pivotalFixable / pivotalLosses : share;
  const worst = Math.max(share, pivotalShare);
  if (worst >= VERDICT_MANAGER_SHARE) return "manager";
  if (worst <= VERDICT_UNLUCKY_SHARE) return "unlucky";
  return "mixed";
}

// --- Standings ------------------------------------------------------------

export type WeekScores = { week: number; scores: Map<number, number>; pairs: Array<[number, number]> };

export function byeCount(playoffTeams: number): number {
  if (playoffTeams <= 0) return 0;
  let size = 1;
  while (size < playoffTeams) size *= 2;
  return size - playoffTeams;
}

export function seedClassOf(seed: number, playoffTeams: number): SeedClass {
  if (playoffTeams <= 0) return "out";
  if (seed <= byeCount(playoffTeams)) return "bye";
  return seed <= playoffTeams ? "in" : "out";
}

function compare(a: number, b: number): GameResult {
  const [x, y] = [Math.round(a * 100), Math.round(b * 100)];
  return x > y ? "W" : x < y ? "L" : "T";
}

/** The week's median score, the line every team plays in a median league. */
export function medianScore(scores: readonly number[]): number {
  const sorted = [...scores].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 ? sorted[Math.floor(mid)]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Ranked by win percentage, then points for: the rule `buildStandings` uses. */
export function standingsFrom(
  weeks: readonly WeekScores[],
  rosterIds: readonly number[],
  playoffTeams: number,
  medianMatchup: boolean,
  override?: { rosterId: number; points: ReadonlyMap<number, number> },
): Array<SeasonLine & { rosterId: number }> {
  const rows = new Map(rosterIds.map((rosterId) => [rosterId, { rosterId, wins: 0, losses: 0, ties: 0, pointsFor: 0 }]));
  const tally = (rosterId: number, result: GameResult) => {
    const row = rows.get(rosterId);
    if (!row) return;
    if (result === "W") row.wins += 1;
    else if (result === "L") row.losses += 1;
    else row.ties += 1;
  };
  for (const week of weeks) {
    const pointsOf = (rosterId: number) => (override && override.rosterId === rosterId ? override.points.get(week.week) : undefined) ?? week.scores.get(rosterId) ?? 0;
    for (const rosterId of week.scores.keys()) {
      const row = rows.get(rosterId);
      if (row) row.pointsFor += pointsOf(rosterId);
    }
    for (const [a, b] of week.pairs) {
      const result = compare(pointsOf(a), pointsOf(b));
      tally(a, result);
      tally(b, result === "W" ? "L" : result === "L" ? "W" : "T");
    }
    if (medianMatchup) {
      const median = medianScore([...week.scores.keys()].map(pointsOf));
      for (const rosterId of week.scores.keys()) tally(rosterId, compare(pointsOf(rosterId), median));
    }
  }
  const pct = (row: { wins: number; losses: number; ties: number }) => {
    const games = row.wins + row.losses + row.ties;
    return games ? (row.wins + row.ties / 2) / games : 0;
  };
  return [...rows.values()]
    .sort((a, b) => pct(b) - pct(a) || b.pointsFor - a.pointsFor || a.rosterId - b.rosterId)
    .map((row, index) => ({ ...row, pointsFor: round2(row.pointsFor), seed: index + 1, seedClass: seedClassOf(index + 1, playoffTeams) }));
}

// --- Bracket --------------------------------------------------------------

export type SleeperBracketGame = {
  r: number;
  m: number;
  t1?: number | null;
  t2?: number | null;
  t1_from?: { w?: number; l?: number } | null;
  t2_from?: { w?: number; l?: number } | null;
  p?: number | null;
};

/** Weeks each round is played over: 0 = one week each, 1 = two-week final, 2 = two weeks each. */
export function roundWeeks(round: number, rounds: number, playoffWeekStart: number, roundType: number): number[] {
  const length = (r: number) => (roundType === 2 || (roundType === 1 && r === rounds) ? 2 : 1);
  let start = playoffWeekStart;
  for (let r = 1; r < round; r += 1) start += length(r);
  return Array.from({ length: length(round) }, (_, i) => start + i);
}

/**
 * Replay the winners bracket with a given seeding. Each seeded slot keeps its
 * seed number and takes whichever team holds that seed; later slots take the
 * winner of the game they point at. A game with a week that has not been played
 * is left pending and nothing past it is decided.
 */
export function replayBracket(args: {
  bracket: readonly SleeperBracketGame[];
  /** Roster at each seed (index 0 = top seed) in the real season: how bracket slots map to seeds. */
  actualSeeds: readonly number[];
  /** Roster at each seed in the season being replayed. */
  seeds: readonly number[];
  rosterId: number;
  playoffWeekStart: number;
  roundType: number;
  /** A roster's points in a week, or null when that week has not been played. */
  pointsOf: (rosterId: number, week: number) => number | null;
  teamName: (rosterId: number) => string;
}): BracketPath | null {
  const { bracket, actualSeeds, seeds, rosterId, playoffWeekStart, roundType, pointsOf, teamName } = args;
  // The winners path only: placement games carry a place other than first, or feed from a loser.
  const games = bracket
    .filter((game) => (game.p == null || game.p === 1) && !game.t1_from?.l && !game.t2_from?.l)
    .sort((a, b) => a.r - b.r || a.m - b.m);
  if (games.length === 0) return null;
  const rounds = Math.max(...games.map((game) => game.r));
  const seedOf = new Map(actualSeeds.map((id, index) => [id, index]));
  const winners = new Map<number, number | null>();
  const path: BracketGame[] = [];
  for (const game of games) {
    const team = (seeded: number | null | undefined, from: { w?: number } | null | undefined): number | null | undefined => {
      if (from?.w != null) return winners.get(from.w) ?? null;
      if (seeded == null) return undefined;
      // Once a round is played Sleeper writes the advancing team into the slot and drops the link,
      // so a team that played in the round before is "the winner of that game", not a seed.
      const feeder = games.find((earlier) => earlier.r === game.r - 1 && (earlier.t1 === seeded || earlier.t2 === seeded));
      if (feeder) return winners.get(feeder.m) ?? null;
      const seed = seedOf.get(seeded);
      return seed === undefined ? undefined : seeds[seed];
    };
    const a = team(game.t1, game.t1_from);
    const b = team(game.t2, game.t2_from);
    // A slot that maps to no seed means the bracket was not seeded from these standings.
    if (a === undefined || b === undefined) return null;
    const weeks = roundWeeks(game.r, rounds, playoffWeekStart, roundType);
    const total = (id: number | null) => {
      if (id === null) return null;
      let sum = 0;
      for (const week of weeks) {
        const points = pointsOf(id, week);
        if (points === null) return null;
        sum += points;
      }
      return sum;
    };
    const [pa, pb] = [total(a), total(b)];
    const winner = pa === null || pb === null || a === null || b === null ? null : pa >= pb ? a : b;
    winners.set(game.m, winner);
    if (a === rosterId || b === rosterId) {
      const mine = a === rosterId;
      const opponent = mine ? b : a;
      path.push({
        round: game.r,
        weeks,
        opponentRosterId: opponent,
        opponentName: opponent === null ? null : teamName(opponent),
        points: (mine ? pa : pb) === null ? null : round2((mine ? pa : pb)!),
        opponentPoints: (mine ? pb : pa) === null ? null : round2((mine ? pb : pa)!),
        result: winner === null ? "pending" : winner === rosterId ? "W" : "L",
      });
    }
  }
  const seed = seeds.indexOf(rosterId);
  const playoffTeams = actualSeeds.length;
  const final = games.find((game) => game.r === rounds && (game.p == null || game.p === 1));
  return {
    games: path,
    rounds,
    champion: final !== undefined && winners.get(final.m) === rosterId,
    madePlayoffs: seed >= 0 && seed < playoffTeams,
    bye: seed >= 0 && seed < byeCount(playoffTeams),
  };
}

// --- Loader ---------------------------------------------------------------

type LeagueResponse = {
  roster_positions?: string[];
  settings?: {
    league_average_match?: number;
    start_week?: number;
    playoff_week_start?: number;
    playoff_teams?: number;
    playoff_round_type?: number;
    divisions?: number;
    waiver_type?: number;
    waiver_budget?: number;
  };
};

type PlayerWeek = { week: number; stats: Record<string, number>; status?: string };

export type SeasonReviewOptions = {
  fetchLeague?: (leagueId: string) => Promise<LeagueResponse>;
  fetchWeek?: (leagueId: string, week: number) => Promise<SleeperMatchupRow[]>;
  fetchBracket?: (leagueId: string) => Promise<SleeperBracketGame[]>;
  fetchSchedule?: (season: number) => Promise<Parameters<typeof byeWeeksByTeam>[0]>;
  loadProjections?: (season: number, week: number) => Promise<WeekProjections>;
  loadPlayers?: () => Promise<Record<string, SleeperPlayer>>;
  /** Weekly waiver, roster change and budget transfer history. */
  fetchTransactions?: (leagueId: string, week: number) => Promise<SleeperWaiverTransaction[]>;
  /** One player's stat line for each week of the season, for historical availability and free-agent scoring. */
  loadPlayerWeeks?: (playerId: string, season: number) => Promise<PlayerWeek[]>;
  budgetMs?: number;
};

const NON_STARTER_SLOTS = new Set(["BN", "IR", "TAXI"]);
const LAST_NFL_WEEK = 18;

/**
 * The week in progress, on the regular-season calendar the review counts in.
 * Sleeper's week number restarts at 1 in the postseason, when every
 * regular-season week is behind us, and means nothing before the season.
 */
export function reviewCurrentWeek(state: { week: number; seasonType: string }): number {
  if (state.seasonType === "post") return LAST_NFL_WEEK + 1;
  return state.seasonType === "regular" ? state.week : 1;
}

function defenseName(playerId: string): string {
  return `${playerId} DST`;
}

export async function loadSeasonReview(
  league: League,
  season: number,
  currentWeek: number,
  rosterId: number,
  options: SeasonReviewOptions = {},
): Promise<SeasonReview> {
  const deadlineAt = Date.now() + (options.budgetMs ?? 45_000);
  const remainingMs = () => Math.max(1, deadlineAt - Date.now());
  const fetchWeek = options.fetchWeek ?? defaultFetchWeek;
  const loadProjections = options.loadProjections ?? ((s: number, w: number) => loadWeekProjections(s, w, { final: true }));

  const [settingsResponse, players] = await Promise.all([
    withDeadline((options.fetchLeague ?? ((id) => fetchJson<LeagueResponse>(`${SLEEPER_BASE}/league/${id}`)))(league.id), Math.min(10_000, remainingMs())),
    withDeadline((options.loadPlayers ?? (() => loadNflPlayersMap()))(), Math.min(15_000, remainingMs())),
  ]);
  const settings = settingsResponse?.settings;
  if (!settings) throw new Error("League settings are not available.");
  const slots = (settingsResponse.roster_positions ?? []).filter((slot) => !NON_STARTER_SLOTS.has(slot));
  if (slots.length === 0) throw new Error("League lineup slots are not available.");
  const teams = (league.standings ?? []).map((row) => ({ rosterId: row.rosterId, teamName: row.teamName, isUser: row.isUser }));
  if (!teams.some((team) => team.rosterId === rosterId)) throw new Error("That team is not in this league.");
  const teamName = (id: number) => teams.find((team) => team.rosterId === id)?.teamName ?? `Team ${id}`;
  const rosterIds = teams.map((team) => team.rosterId);

  const startWeek = Math.max(1, settings.start_week ?? 1);
  const playoffWeekStart = settings.playoff_week_start && settings.playoff_week_start > 0 ? settings.playoff_week_start : DEFAULT_LAST_REGULAR_WEEK + 1;
  const playoffTeams = settings.playoff_teams && settings.playoff_teams > 0 ? settings.playoff_teams : 0;
  // With playoffs switched off, every week the league plays is a regular-season week.
  const lastRegularWeek = playoffTeams > 0 ? playoffWeekStart - 1 : LAST_NFL_WEEK;
  const medianMatchup = settings.league_average_match === 1;
  const roundType = settings.playoff_round_type ?? 0;
  // A week counts once it is behind the current one; the week in progress is never scored.
  const throughWeek = Math.min(currentWeek - 1, LAST_NFL_WEEK);

  type Loaded = { week: number; rows: SleeperMatchupRow[]; projections: WeekProjections } | { week: number; rows: null; projections: null };
  const loaded: Loaded[] = [];
  // Late weeks Sleeper answers with no matchups at all: the league had stopped playing, which is not a failed load.
  const unplayedWeeks = new Set<number>();
  const loadOne = async (week: number): Promise<Loaded> => {
    if (Date.now() >= deadlineAt) return { week, rows: null, projections: null };
    try {
      const [rows, projections] = await Promise.all([
        withDeadline(fetchWeek(league.id, week), remainingMs()),
        withDeadline(loadProjections(season, week), remainingMs()),
      ]);
      if (Array.isArray(rows) && rows.length === 0 && week > DEFAULT_LAST_REGULAR_WEEK) unplayedWeeks.add(week);
      if (!Array.isArray(rows) || rows.length === 0 || projections.players.size === 0) return { week, rows: null, projections: null };
      return { week, rows, projections };
    } catch {
      return { week, rows: null, projections: null };
    }
  };
  for (let week = startWeek; week <= throughWeek; week += 4) {
    const batch = Array.from({ length: Math.min(4, throughWeek - week + 1) }, (_, i) => week + i);
    loaded.push(...(await Promise.all(batch.map(loadOne))).filter((entry) => !unplayedWeeks.has(entry.week)));
  }
  let bracket: SleeperBracketGame[] | null = null;
  if (playoffTeams > 0) {
    try {
      bracket = await withDeadline((options.fetchBracket ?? ((id) => fetchJson<SleeperBracketGame[]>(`${SLEEPER_BASE}/league/${id}/winners_bracket`)))(league.id), Math.min(10_000, remainingMs()));
      if (!Array.isArray(bracket)) bracket = null;
    } catch {
      bracket = null;
    }
  }

  const waiverMode = settings.waiver_type === undefined ? league.waivers?.type ?? null
    : ({ 0: "rolling", 1: "reverse_standings", 2: "faab" } as Record<number, string>)[settings.waiver_type] ?? null;
  const leagueFaabBudget = waiverMode === "faab" ? settings.waiver_budget ?? league.waivers?.budget ?? null : null;
  const transactionsByWeek = new Map<number, SleeperWaiverTransaction[]>();
  let waiversIncomplete = false;
  const fetchTransactions = options.fetchTransactions
    ?? ((id: string, week: number) => fetchJson<SleeperWaiverTransaction[]>(`${SLEEPER_BASE}/league/${id}/transactions/${week}`));
  const transactionWeeks = Array.from({ length: Math.max(0, throughWeek) }, (_, i) => i + 1);
  const transactionResults = await Promise.allSettled(transactionWeeks.map((week) => withDeadline(fetchTransactions(league.id, week), remainingMs())));
  transactionResults.forEach((result, index) => {
    if (result.status === "fulfilled" && Array.isArray(result.value)) transactionsByWeek.set(transactionWeeks[index]!, result.value);
    else waiversIncomplete = true;
  });
  const claimsMode = waiversIncomplete ? null : waiverMode;
  const faabBudget = waiversIncomplete ? null : leagueFaabBudget;
  const rowsByWeek = new Map(loaded.flatMap(({ week, rows }) => rows ? [[week, rows] as const] : []));
  const replayWeeks: Array<{ frame: ReplayWeek; projectedIds: Iterable<string> }> = [];
  const positionPointsOf = async (id: string, week: number) => {
    for (const row of rowsByWeek.get(week) ?? []) {
      const points = row.players_points?.[id];
      if (typeof points === "number" && Number.isFinite(points)) return points;
    }
    return actualPointsOf(id, week);
  };
  const loadPlayerWeeks = options.loadPlayerWeeks ?? (async (playerId: string, playerSeason: number) =>
    (await loadSleeperPlayerWeeklySeason(playerId, playerSeason)).flatMap((row): PlayerWeek[] => {
      if (typeof row.week !== "number") return [];
      return [{ week: row.week, stats: sleeperActualStats(row), status: typeof row.status === "string" ? row.status : undefined }];
    }));
  const playerWeeks = new Map<string, Promise<PlayerWeek[]>>();
  const playerWeek = async (playerId: string, week: number) => {
    if (!playerWeeks.has(playerId)) playerWeeks.set(playerId, loadPlayerWeeks(playerId, season));
    return (await withDeadline(playerWeeks.get(playerId)!, remainingMs())).find((entry) => entry.week === week);
  };
  const fetchSchedule = options.fetchSchedule ?? ((year: number) =>
    fetchJson<Parameters<typeof byeWeeksByTeam>[0]>(`${SLEEPER_BASE.replace("/v1", "")}/schedule/nfl/regular/${year}`));
  let byeWeeks: Promise<Map<string, number>> | undefined;
  let statusLoadFailed = false;
  const uncertainWeeks = new Set<number>();
  /** A player's points in one week in this league's scoring, from his own stat line; null when it cannot be read. */
  const actualPointsOf = async (playerId: string, week: number): Promise<number | null> => {
    if (Date.now() >= deadlineAt) {
      waiversIncomplete = true;
      return null;
    }
    try {
      const row = await playerWeek(playerId, week);
      // No stat line that week: he did not play, which scores nothing.
      if (!row) return 0;
      // A kicker's real line carries exact field-goal yardage, which the projection scorer only estimates.
      if (positionOf(playerId) === "K" && league.scoringSettings) return scoreActualPlayerStats("K", row.stats, league.scoringSettings);
      return projectedPlayerPoints({ position: positionOf(playerId) }, { stats: row.stats }, league);
    } catch {
      waiversIncomplete = true;
      return null;
    }
  };

  const positionOf = (playerId: string) => (/^[A-Z]{2,3}$/.test(playerId) ? "DEF" : players[playerId]?.position ?? "");
  const nameOf = (playerId: string) => {
    if (positionOf(playerId) === "DEF" && !players[playerId]?.full_name) return defenseName(playerId);
    const player = players[playerId];
    return player?.full_name ?? ([player?.first_name, player?.last_name].filter(Boolean).join(" ") || `Player ${playerId}`);
  };

  // Trading away the drop would invalidate the later transaction.
  const traded = new Set([...transactionsByWeek.values()].flat().flatMap((tx) =>
    tx.status === "complete" && tx.type === "trade" && tx.roster_ids?.includes(rosterId) ? Object.keys(tx.drops ?? {}) : [],
  ));

  // Who is top tier each week, from that week's projections and from points per game so far.
  const protectedByWeek = new Map<number, Set<string>>();
  const seasonTotals = new Map<string, { points: number; games: number }>();
  const projectedOf = (projections: WeekProjections, playerId: string): number | null => {
    const entry = projections.players.get(playerId);
    if (!entry) return null;
    const points = projectedPlayerPoints({ position: positionOf(playerId) }, entry, league);
    return points > 0 ? points : null;
  };
  const weekScores: WeekScores[] = [];
  const reviewWeeks: ReviewWeek[] = [];
  const missingWeeks: number[] = [];
  const pointsByWeek = new Map<number, Map<number, number>>();

  for (const item of loaded) {
    const { week } = item;
    if (!item.rows) {
      missingWeeks.push(week);
      continue;
    }
    const { rows, projections } = item;
    const scores = new Map<number, number>();
    for (const row of rows) {
      const points = row.custom_points ?? row.points;
      if (typeof points === "number" && Number.isFinite(points)) scores.set(row.roster_id, points);
    }
    // A league-wide zero week has not been played, whatever the calendar says. A team in a matchup with no score at all
    // means the week's data is incomplete, and standings built on it would hand its opponent a win.
    const unscored = rows.some((row) => row.matchup_id != null && !scores.has(row.roster_id));
    if (unscored || ![...scores.values()].some((points) => points !== 0)) {
      missingWeeks.push(week);
      continue;
    }
    pointsByWeek.set(week, scores);
    const byMatchup = new Map<number, number[]>();
    for (const row of rows) {
      if (row.matchup_id == null) continue;
      byMatchup.set(row.matchup_id, [...(byMatchup.get(row.matchup_id) ?? []), row.roster_id]);
    }
    const pairs = [...byMatchup.values()].filter((pair): pair is [number, number] => pair.length === 2);
    if (week <= lastRegularWeek) weekScores.push({ week, scores, pairs });

    const top = new Set<string>();
    for (const [position, count] of Object.entries(PROTECTED_TIER)) {
      const projected: Array<[string, number]> = [];
      for (const playerId of projections.players.keys()) {
        if (positionOf(playerId) !== position) continue;
        const points = projectedOf(projections, playerId);
        if (points !== null) projected.push([playerId, points]);
      }
      projected.sort((a, b) => b[1] - a[1]).slice(0, count).forEach(([playerId]) => top.add(playerId));
      [...seasonTotals.entries()]
        .filter(([playerId, total]) => positionOf(playerId) === position && total.games >= PROTECTED_MIN_GAMES)
        .map(([playerId, total]) => [playerId, total.points / total.games] as const)
        .sort((a, b) => b[1] - a[1]).slice(0, count).forEach(([playerId]) => top.add(playerId));
    }
    protectedByWeek.set(week, top);
    const isProtected = (playerId: string) => {
      for (let back = 0; back <= PROTECTED_MEMORY_WEEKS; back += 1) {
        if (protectedByWeek.get(week - back)?.has(playerId)) return true;
      }
      return false;
    };

    const mine = rows.find((row) => row.roster_id === rosterId);
    if (mine?.starters && mine.players) {
      const playerPoints = mine.players_points ?? {};
      const toLineupPlayer = (playerId: string): LineupPlayer => ({
        playerId, position: positionOf(playerId), name: nameOf(playerId), projected: projectedOf(projections, playerId), points: playerPoints[playerId] ?? 0,
      });
      const lineup: LineupSlot[] = mine.starters.map((playerId, index) => ({
        slot: slots[index] ?? "FLEX",
        player: playerId && playerId !== "0" ? toLineupPlayer(playerId) : null,
      }));
      // Only an explicit designation for this week can override a missing projection.
      // Current injury tags and a post-game DNP are not pregame evidence.
      await Promise.all(lineup.map(async ({ player }) => {
        if (!player || player.projected !== null) return;
        try {
          const team = projections.unscheduledTeams?.[player.playerId];
          if (team) {
            byeWeeks ??= withDeadline(fetchSchedule(season), remainingMs())
              .then((games) => byeWeeksByTeam(games, canonicalTeam))
              .catch(() => {
                statusLoadFailed = true;
                return new Map<string, number>();
              });
            if ((await byeWeeks).get(canonicalTeam(team)) === week) {
              player.confirmedInactive = true;
              return;
            }
          }
          const history = await playerWeek(player.playerId, week);
          const status = history?.status?.trim().toLowerCase();
          if (status === "inactive" || status === "out" || status === "bye") {
            player.confirmedInactive = true;
            return;
          }
        } catch {
          statusLoadFailed = true;
        }
        uncertainWeeks.add(week);
      }));
      const starters = new Set(mine.starters);
      const bench = mine.players.filter((playerId) => !starters.has(playerId)).map(toLineupPlayer);
      const moves = bestReasonableMoves(lineup, bench, isProtected);
      const points = scores.get(rosterId) ?? 0;
      const projected = lineup.reduce((sum, slot) => sum + (slot.player?.projected ?? 0), 0);
      const bestPoints = round2(points + moves.reduce((sum, move) => sum + move.gain, 0));
      const opponentId = pairs.find((pair) => pair.includes(rosterId))?.find((id) => id !== rosterId) ?? null;
      const opponentRow = opponentId === null ? undefined : rows.find((row) => row.roster_id === opponentId);
      const opponentPoints = opponentId === null ? null : scores.get(opponentId) ?? null;
      const opponentProjected = opponentRow?.starters
        ? opponentRow.starters.reduce((sum, playerId) => sum + (projectedOf(projections, playerId) ?? 0), 0)
        : null;
      const median = medianMatchup && week <= lastRegularWeek ? medianScore([...scores.values()]) : null;
      const result = opponentPoints === null ? null : compare(points, opponentPoints);

      // Pickups are judged against the lineup after the start/sit calls, so the two gains add up.
      const unplaced = [...moves];
      const afterMoves: LineupSlot[] = lineup.map((slot) => {
        const at = unplaced.findIndex((item) => item.sit.playerId === (slot.player?.playerId ?? "0") && item.slot === slot.slot);
        if (at < 0) return slot;
        // Empty slots all carry the id "0", so each move is used once.
        const [move] = unplaced.splice(at, 1);
        return { slot: slot.slot, player: bench.find((player) => player.playerId === move!.start.playerId) ?? slot.player };
      });
      const committed = new Set((transactionsByWeek.get(week) ?? []).flatMap((tx) =>
        tx.status === "complete" ? Object.entries({ ...tx.drops, ...tx.adds }).filter(([, owner]) => owner === rosterId).map(([id]) => id) : [],
      ));
      for (const id of traded) committed.add(id);
      replayWeeks.push({
        frame: {
          week, lineup: afterMoves, roster: [...new Set(mine.players)].map((id) => lineup.find(({ player }) => player?.playerId === id)?.player ?? toLineupPlayer(id)),
          isProtected, player: toLineupPlayer, committed,
          room: (settingsResponse.roster_positions?.filter((slot) => slot !== "IR" && slot !== "TAXI").length ?? slots.length) - new Set(mine.players).size,
        },
        projectedIds: projections.players.keys(),
      });
      const medianResult = median === null ? null : compare(points, median);
      // The median is everyone's score, so the picked team's better score moves it only slightly; recompute it.
      const bestMedianResult = median === null ? null : compare(bestPoints, medianScore([...scores.entries()].map(([id, value]) => (id === rosterId ? bestPoints : value))));
      // What the median "opponent" was expected to score: the median of every lineup's projection.
      const medianProjected = median === null ? null : medianScore(rows.map((row) => (row.starters ?? []).reduce((sum, playerId) => sum + (projectedOf(projections, playerId) ?? 0), 0)));
      reviewWeeks.push({
        week,
        stage: week <= lastRegularWeek ? "regular" : "consolation",
        status: "ok",
        opponentRosterId: opponentId,
        opponentName: opponentId === null ? null : teamName(opponentId),
        points: round2(points),
        projected: round2(projected),
        opponentPoints: opponentPoints === null ? null : round2(opponentPoints),
        opponentProjected: opponentProjected === null ? null : round2(opponentProjected),
        result,
        medianPoints: median === null ? null : round2(median),
        medianResult,
        medianCause: medianResult !== "L" || median === null || medianProjected === null ? null
          : bestMedianResult === "W" ? "fixable"
          // Not winnable with the best lineup, so the lineup as set stands in for it and the cause is one of the other three.
          : lossCause({ incomplete: uncertainWeeks.has(week), points, projected, bestPoints: points, opponentPoints: median, opponentProjected: medianProjected }),
        bestPoints: round2(bestPoints),
        bestResult: opponentPoints === null ? null : compare(bestPoints, opponentPoints),
        bestMedianResult,
        pickup: null,
        streaming: [],
        pickupPoints: bestPoints,
        pickupResult: opponentPoints === null ? null : compare(bestPoints, opponentPoints),
        pickupMedianResult: bestMedianResult,
        cause: result === "L" && opponentPoints !== null && opponentProjected !== null
          ? lossCause({ incomplete: uncertainWeeks.has(week), points, projected, bestPoints, opponentPoints, opponentProjected })
          : null,
        pivotal: null,
        moves,
        letdowns: lineup
          .map((slot) => slot.player)
          .filter((player): player is LineupPlayer => player !== null && player.projected !== null && isProtected(player.playerId) && player.points <= LETDOWN_SHARE * player.projected)
          .map(toReviewPlayer),
      });
    }

    for (const row of rows) {
      for (const [playerId, points] of Object.entries(row.players_points ?? {})) {
        // A projected zero-point performance counts. Without a projection or points, participation is unknown.
        if (points === 0 && projectedOf(projections, playerId) === null) continue;
        const total = seasonTotals.get(playerId) ?? { points: 0, games: 0 };
        total.points += points;
        total.games += 1;
        seasonTotals.set(playerId, total);
      }
    }
  }

  const actual = standingsFrom(weekScores, rosterIds, playoffTeams, medianMatchup);
  const divisions = (settings.divisions ?? 0) > 0 || league.playoffs?.positionKnown === false;
  const bracketFor = (standings: typeof actual, override?: ReadonlyMap<number, number>) => {
    if (!bracket || divisions || playoffTeams <= 0) return null;
    return replayBracket({
      bracket, rosterId, playoffWeekStart, roundType, teamName,
      actualSeeds: actual.slice(0, playoffTeams).map((row) => row.rosterId),
      seeds: standings.map((row) => row.rosterId),
      pointsOf: (id, week) => {
        const scores = pointsByWeek.get(week);
        if (!scores || week > throughWeek) return null;
        return (id === rosterId ? override?.get(week) : null) ?? scores.get(id) ?? null;
      },
    });
  };
  const replay = new WaiverReplay(replayWeeks.map(({ frame }) => frame), positionPointsOf, bestPickup, (delta) => {
    const points = new Map(reviewWeeks.map((entry) => [entry.week, round2(entry.bestPoints + delta(entry.week))]));
    const standings = standingsFrom(weekScores, rosterIds, playoffTeams, medianMatchup, { rosterId, points });
    const { wins, ties } = standings.find((row) => row.rosterId === rosterId)!;
    const path = bracketFor(standings, points);
    const scoringWeeks = new Set(weekScores.map((entry) => entry.week));
    for (const game of path?.games ?? []) for (const week of game.weeks) scoringWeeks.add(week);
    const playoffRound = path?.champion ? path.rounds + 1 : path?.games.at(-1)?.round ?? 0;
    return { wins, ties, playoffRound, scoringWeeks };
  });
  for (const { frame, projectedIds } of replayWeeks) {
    const { week } = frame;
    const rows = rowsByWeek.get(week)!;
    const prior = rowsByWeek.get(week - 1);
    const rowsComplete = (snapshot: typeof rows) => rosterIds.every((id) => snapshot.some((row) => row.roster_id === id && Array.isArray(row.players)));
    const complete = rowsComplete(rows);
    const review = reviewWeeks.find((entry) => entry.week === week)!;
    const earlier = weekScores.filter((entry) => entry.week < week);
    // Priority ties and post-regular-season reverse ordering are ambiguous.
    const standingsKnown = claimsMode === "reverse_standings" && week > startWeek && week <= lastRegularWeek
      && earlier.length === week - startWeek && earlier.every((entry) => entry.pairs.length * 2 === rosterIds.length);
    const priorScores = standingsKnown ? standingsFrom(earlier, rosterIds, playoffTeams, medianMatchup, {
      rosterId, points: new Map(reviewWeeks.filter((entry) => entry.week < week).map((entry) => [entry.week, round2(entry.bestPoints + replay.points(entry.week))])),
    }) : [];
    const pct = (row: typeof priorScores[number]) => {
      const games = row.wins + row.losses + row.ties;
      return games ? (row.wins + row.ties / 2) / games : 0;
    };
    const own = priorScores.find((entry) => entry.rosterId === rosterId);
    const reverseOrder = own ? [rosterId, ...priorScores.filter((entry) => pct(entry) > pct(own)).map((entry) => entry.rosterId)] : [];
    const { touched, claims } = waiverWindow({ history: transactionsByWeek, week, rosterId, budget: faabBudget,
      spent: replay.spent, mode: claimsMode, lastPriorityUsed: replay.lastPriorityUsed, reverseOrder });
    const rostered = new Set(rows.flatMap((row) => row.players ?? []));
    const previouslyRostered = new Set(prior?.flatMap((row) => row.players ?? []));
    const knownWindow = transactionsByWeek.has(week) && complete
      && (prior ? rowsComplete(prior) : week === 1);
    const candidates: PickupCandidate[] = [];
    for (const id of projectedIds) {
      if (frame.roster.some((player) => player.playerId === id) || previouslyRostered.has(id)) continue;
      const claim = claims.get(id);
      if (claim && !rostered.has(id)) continue;
      if (!claim && (rostered.has(id) || touched.has(id) || !complete)) continue;
      const player = frame.player(id);
      if (player.projected === null || !player.position) continue;
      candidates.push({ ...player, kind: claim ? "claim" : "free-agent", bid: claim?.bid ?? null });
    }
    if (knownWindow) {
      const pickup = await replay.addForWeek(frame, candidates.filter((candidate) => !STREAMING_SLOTS.has(candidate.position)), claims);
      review.pickup = pickup ? acquisitionDisplay(pickup) : null;
    }
    // Streaming remains a single-week comparison kept outside the replay.
    for (const slot of STREAMING_SLOTS) {
      const choice = bestPickup(frame.lineup, candidates, frame.isProtected, (candidateSlot) => candidateSlot === slot);
      if (!choice) continue;
      const points = await positionPointsOf(choice.candidate.playerId, week);
      if (points === null) continue;
      const over = frame.lineup[choice.slotIndex]!;
      const gain = points - (over.player?.points ?? 0);
      if (gain < MIN_MOVE_GAIN) continue;
      const claim = claims.get(choice.candidate.playerId);
      review.streaming.push({
        kind: choice.candidate.kind, slot, add: toReviewPlayer({ ...choice.candidate, points }),
        over: toReviewPlayer(over.player ?? { playerId: "0", position: slot, name: "Empty slot", projected: null, points: 0 }),
        gain: round2(gain), bid: claim?.bid ?? null, budgetLeft: claim?.budgetLeft ?? null,
        ...(claim?.priority ? { priority: claim.priority } : {}),
      });
    }
  }

  for (const week of reviewWeeks) {
    week.pickupPoints = round2(week.bestPoints + replay.points(week.week));
    week.dropLosses = replay.pickups.flatMap((pickup) => pickup.losses
      .filter((loss) => loss.week === week.week && pickup.drop)
      .map((loss) => ({ name: pickup.drop!.name, points: round2(loss.points) })));
    week.retainedStarts = replay.pickups.flatMap((pickup) => pickup.starts
      .filter((start) => pickup.week < start.week && start.week === week.week)
      .map((start) => ({ player: toReviewPlayer(start.player), acquiredWeek: pickup.week, gain: round2(start.gain) })));
    if (week.opponentPoints !== null) week.pickupResult = compare(week.pickupPoints, week.opponentPoints);
    if (week.result === "L" && week.bestResult !== "W" && week.pickupResult === "W") week.cause = "pickup";
    if (week.medianResult !== null) {
      const updatedScores = [...pointsByWeek.get(week.week)!].map(([id, points]) => id === rosterId ? week.pickupPoints : points);
      week.pickupMedianResult = compare(week.pickupPoints, medianScore(updatedScores));
      if (week.medianResult === "L" && week.bestMedianResult !== "W" && week.pickupMedianResult === "W") week.medianCause = "pickup";
    }
  }

  // Standings as played, and with the picked team's best reasonable score each week.
  const correctedPoints = new Map(reviewWeeks.map((week) => [week.week, week.pickupPoints]));
  const corrected = standingsFrom(weekScores, rosterIds, playoffTeams, medianMatchup, { rosterId, points: correctedPoints });
  const lineFor = (rows: typeof actual) => rows.find((row) => row.rosterId === rosterId)!;
  const withNames = (rows: typeof actual): StandingsLine[] => rows.map((row) => ({ ...row, teamName: teamName(row.rosterId), isPicked: row.rosterId === rosterId }));
  const actualLine = lineFor(actual);

  // A loss is pivotal when winning it alone reaches a better seed class.
  const classRank: Record<SeedClass, number> = { out: 0, in: 1, bye: 2 };
  for (const week of reviewWeeks) {
    if (week.stage !== "regular" || divisions) continue;
    // The score that wins every game lost that week: the opponent's, the median's, or both.
    const toBeat = [week.result === "L" ? week.opponentPoints : null, week.medianResult === "L" ? week.medianPoints : null].filter((value): value is number => value !== null);
    if (toBeat.length === 0) continue;
    let needed = Math.max(...toBeat) + 0.01;
    if (week.medianResult === "L") {
      // This team's own score is part of the median, so a higher score lifts the bar. A score clears the median
      // exactly when it is above the middle one of everyone else's scores.
      const others = [...(pointsByWeek.get(week.week) ?? new Map<number, number>()).entries()].filter(([id]) => id !== rosterId).map(([, points]) => points).sort((a, b) => a - b);
      if (others.length > 0) needed = Math.max(needed, others[Math.floor(others.length / 2)]! + 0.01);
    }
    const flipped = standingsFrom(weekScores, rosterIds, playoffTeams, medianMatchup, { rosterId, points: new Map([[week.week, needed]]) });
    const reached = lineFor(flipped).seedClass;
    if (classRank[reached] > classRank[actualLine.seedClass]) week.pivotal = reached;
  }

  // Bracket replay.
  let bracketReason: SeasonReview["outcome"]["bracketReason"] = null;
  let actualBracket: BracketPath | null = null;
  let correctedBracket: BracketPath | null = null;
  if (playoffTeams <= 0) bracketReason = "no-playoffs";
  else if (divisions) bracketReason = "divisions";
  else if (!bracket) bracketReason = "unavailable";
  else {
    actualBracket = bracketFor(actual);
    correctedBracket = bracketFor(corrected, correctedPoints);
    if (!actualBracket || !correctedBracket) {
      actualBracket = null;
      correctedBracket = null;
      bracketReason = "unmapped";
    }
  }
  // Playoff weeks the team really played in the winners bracket count; consolation games do not.
  if (actualBracket) {
    const bracketWeeks = new Set(actualBracket.games.flatMap((game) => game.weeks));
    for (const week of reviewWeeks) if (week.stage === "consolation" && bracketWeeks.has(week.week)) week.stage = "playoff";
  }

  // A round played over two weeks is won or lost on the combined score, so its legs are judged
  // together: one loss at most, carried by the last leg, and none while the round is unfinished.
  const legOfLongRound = new Set<number>();
  const lostLongRound = new Set<number>();
  const lostRoundLegs = new Set<number>();
  for (const game of actualBracket?.games ?? []) {
    if (game.weeks.length < 2) continue;
    const legs = reviewWeeks.filter((week) => game.weeks.includes(week.week));
    for (const leg of legs) {
      legOfLongRound.add(leg.week);
      leg.cause = null;
    }
    const last = legs.find((leg) => leg.week === game.weeks[game.weeks.length - 1]);
    if (game.result !== "L" || !last || legs.length !== game.weeks.length) continue;
    const total = (value: (week: ReviewWeek) => number | null) => legs.reduce((all, leg) => all + (value(leg) ?? 0), 0);
    lostLongRound.add(last.week);
    for (const leg of legs) lostRoundLegs.add(leg.week);
    last.cause = lossCause({
      incomplete: legs.some((leg) => uncertainWeeks.has(leg.week)),
      points: total((leg) => leg.points),
      projected: total((leg) => leg.projected),
      bestPoints: total((leg) => leg.bestPoints),
      pickupPoints: total((leg) => leg.pickupPoints),
      opponentPoints: total((leg) => leg.opponentPoints),
      opponentProjected: total((leg) => leg.opponentProjected),
    });
  }

  const counted = reviewWeeks.filter((week) => week.stage !== "consolation");
  const regular = reviewWeeks.filter((week) => week.stage === "regular");
  // Losses are games lost: the head-to-head game, and in a median league the game against the median too.
  const losses: Array<{ week: ReviewWeek; cause: LossCause | null }> = [];
  for (const week of counted) {
    if (legOfLongRound.has(week.week) ? lostLongRound.has(week.week) : week.result === "L") losses.push({ week, cause: week.cause });
    if (week.medianResult === "L") losses.push({ week, cause: week.medianCause });
  }
  // For points totals a lost two-week round is both of its legs, though it is one loss.
  const lossWeeks = counted.filter((week) => lostRoundLegs.has(week.week) || losses.some((loss) => loss.week === week));
  const causes: Record<LossCause, number> = { unknown: 0, fixable: 0, pickup: 0, busted: 0, opponent: 0, outmatched: 0 };
  for (const loss of losses) if (loss.cause) causes[loss.cause] += 1;
  // A playoff loss ends the season, so it is always a pivotal one.
  const pivotal = losses.filter((loss) => loss.week.pivotal !== null || loss.week.stage === "playoff");
  const sum = (weeks: readonly ReviewWeek[], value: (week: ReviewWeek) => number) => round2(weeks.reduce((total, week) => total + value(week), 0));
  const allPlay = { wins: 0, losses: 0, ties: 0 };
  for (const week of weekScores) {
    const minePoints = week.scores.get(rosterId);
    if (minePoints === undefined) continue;
    for (const [id, points] of week.scores) {
      if (id === rosterId) continue;
      const result = compare(minePoints, points);
      if (result === "W") allPlay.wins += 1;
      else if (result === "L") allPlay.losses += 1;
      else allPlay.ties += 1;
    }
  }
  const fixable = causes.fixable + causes.pickup;
  const pivotalFixable = pivotal.filter((loss) => loss.cause === "fixable" || loss.cause === "pickup").length;

  return {
    leagueId: league.id,
    season,
    rosterId,
    teamName: teamName(rosterId),
    teams,
    throughWeek,
    missingWeeks,
    statusLoadFailed,
    waiversIncomplete,
    medianMatchup,
    verdict: { label: causes.unknown || missingWeeks.length ? "incomplete" : verdictLabel(losses.length, fixable, pivotal.length, pivotalFixable), losses: losses.length, fixable, fixableByPickup: causes.pickup, pivotalLosses: pivotal.length, pivotalFixable },
    totals: {
      startSitLeft: sum(regular, (week) => week.bestPoints - week.points),
      pickupsLeft: sum(regular, (week) => week.pickupPoints - week.bestPoints),
      winsLeft: lineFor(corrected).wins - actualLine.wins,
      lineupVsProjection: sum(regular, (week) => week.points - week.projected),
      lineupVsProjectionInLosses: sum(lossWeeks, (week) => week.points - week.projected),
      opponentsVsProjection: sum(regular.filter((week) => week.opponentPoints !== null && week.opponentProjected !== null), (week) => week.opponentPoints! - week.opponentProjected!),
      allPlay,
      causes,
    },
    weeks: reviewWeeks,
    outcome: {
      actual: actualLine,
      corrected: lineFor(corrected),
      standings: withNames(actual),
      correctedStandings: withNames(corrected),
      actualBracket,
      correctedBracket,
      bracketReason,
    },
  };
}

// --- Route ----------------------------------------------------------------

const querySchema = z.object({
  leagueId: z.string().min(1).max(80),
  rosterId: z.number().int().min(1).max(64).optional(),
});

/** Completed weeks never change, so a finished review is stored until another week completes. */
function cacheKey(leagueId: string, rosterId: number, throughWeek: number): string {
  return `season-review-v4:${leagueId}:${rosterId}:${throughWeek}`;
}

const REVIEW_CACHE_MS = 24 * 60 * 60 * 1000;

/** GET /api/data/season-review?leagueId=&rosterId= */
export async function handleSeasonReview(req: Request): Promise<Response> {
  try {
    const params = new URL(req.url).searchParams;
    const rosterParam = params.get("rosterId");
    const parsed = querySchema.safeParse({ leagueId: params.get("leagueId") ?? "", rosterId: rosterParam ? Number(rosterParam) : undefined });
    if (!parsed.success) return badRequest("Invalid season review request.");
    const viewer = await resolveSleeperUserId(req);
    if (!viewer) return unauthorized("Sign in required.");
    if (!(await viewerBelongsToLeague(viewer, parsed.data.leagueId))) return forbidden("League is not in your Sleeper account.");
    const cached = await readUserDashboardCache(viewer);
    const league = cached?.dashboard.leagues.find((item) => item.id === parsed.data.leagueId);
    if (!cached || !league) return json({ error: "League data is still loading." }, 409);
    const rosterId = parsed.data.rosterId ?? league.standings.find((row) => row.isUser)?.rosterId;
    if (rosterId === undefined || !league.standings.some((row) => row.rosterId === rosterId)) return badRequest("That team is not in this league.");

    // The dashboard's week is Sleeper's raw number; the season type says which calendar it is on.
    const currentWeek = await readNflState()
      .then((state) => (state.season === cached.dashboard.season ? reviewCurrentWeek(state) : cached.dashboard.week))
      .catch(() => cached.dashboard.week);
    const key = cacheKey(league.id, rosterId, Math.min(currentWeek - 1, LAST_NFL_WEEK));
    const stored = await db.select().from(schema.sourceCache).where(eq(schema.sourceCache.cacheKey, key)).limit(1);
    // Scores of a finished week can still be corrected, so a stored review is recomputed after a day.
    if (stored[0] && Date.now() - stored[0].fetchedAt.getTime() < REVIEW_CACHE_MS) {
      // Team names and "is this mine" follow the viewer, not whoever filled the cache.
      const review = decodeSourceCachePayload(stored[0].payload) as SeasonReview;
      return json({ ...review, teams: league.standings.map((row) => ({ rosterId: row.rosterId, teamName: row.teamName, isUser: row.isUser })) });
    }
    const review = await loadSeasonReview(league, cached.dashboard.season, currentWeek, rosterId);
    // A partial review is not stored: missing weeks, waiver data or a bracket that failed to load should be tried again.
    if (review.missingWeeks.length === 0 && !review.waiversIncomplete && !review.statusLoadFailed && review.outcome.bracketReason !== "unavailable") {
      const payload = encodeSourceCachePayload(review);
      await db.insert(schema.sourceCache).values({ cacheKey: key, payload, fetchedAt: new Date() })
        .onConflictDoUpdate({ target: schema.sourceCache.cacheKey, set: { payload, fetchedAt: new Date() } });
    }
    return json(review);
  } catch (error) {
    return internalError(error);
  }
}
