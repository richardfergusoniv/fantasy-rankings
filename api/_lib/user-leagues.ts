import { eq } from "drizzle-orm";
import { db, schema } from "./db.js";
import {
  leagueDataTtlMs,
  leagueRostersCacheKey,
  nflStateCacheKey,
  userLeaguesCacheKey,
  type LeagueRosters,
  type RosterSlot,
} from "./league-relevance.js";
import { SLEEPER_BASE, fetchJsonWithRetry, type SleeperLeague, type SleeperRoster } from "./sleeper.js";
import { decodeSourceCachePayload, encodeSourceCachePayload } from "./source-cache-payload.js";

/**
 * Look up the current NFL season from Sleeper, then the signed-in user's
 * leagues and those leagues' rosters. League lists are cached per Sleeper
 * user. Rosters are cached per league so friends in the same league share
 * one Sleeper read. Nothing here uses a fixed league list or owner id.
 */

export type NflState = {
  season: number;
  week: number;
  seasonType: string;
};

export type UserLeagues = NflState & {
  leagues: SleeperLeague[];
};

const NFL_STATE_KEY = nflStateCacheKey();

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseNflState(value: unknown): NflState | null {
  if (!isRecord(value)) return null;
  const { season, week, seasonType } = value;
  if (typeof season !== "number" || !Number.isInteger(season) || season < 2000) return null;
  if (typeof week !== "number" || !Number.isInteger(week)) return null;
  if (typeof seasonType !== "string") return null;
  return { season, week, seasonType };
}

function isSleeperLeague(value: unknown): value is SleeperLeague {
  if (!isRecord(value)) return false;
  return typeof value.league_id === "string" && value.league_id.length > 0 && typeof value.name === "string";
}

function parseLeagueList(value: unknown): SleeperLeague[] | null {
  if (!Array.isArray(value) || !value.every(isSleeperLeague)) return null;
  return value;
}

function parseRosterCache(value: unknown): RosterSlot[] | null {
  if (!isRecord(value) || !Array.isArray(value.rosters)) return null;
  const parsed: RosterSlot[] = [];
  for (const roster of value.rosters) {
    if (!isRecord(roster)) return null;
    const { ownerId, playerIds } = roster;
    if (!(ownerId === null || typeof ownerId === "string")) return null;
    if (!Array.isArray(playerIds) || !playerIds.every((id) => typeof id === "string")) return null;
    parsed.push({ ownerId, playerIds });
  }
  return parsed;
}

async function readCachedPayload(cacheKey: string): Promise<{ value: unknown; fresh: boolean } | null> {
  const rows = await db
    .select()
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, cacheKey))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    return {
      value: decodeSourceCachePayload(row.payload),
      fresh: Date.now() - row.fetchedAt.getTime() <= leagueDataTtlMs(),
    };
  } catch {
    return null;
  }
}

async function writeCache(cacheKey: string, payload: unknown): Promise<void> {
  try {
    const body = encodeSourceCachePayload(payload);
    const fetchedAt = new Date();
    await db.insert(schema.sourceCache).values({ cacheKey, payload: body, fetchedAt }).onConflictDoUpdate({
      target: schema.sourceCache.cacheKey,
      set: { payload: body, fetchedAt },
    });
  } catch (err) {
    console.error("[user-leagues] cache write failed", cacheKey, err instanceof Error ? err.message : err);
  }
}

/**
 * Default total budget for the Sleeper retries in one user-leagues read.
 * These helpers run inside other people's deadlines (draft-center's 60s
 * function, the dashboard build), and their cached fallbacks are the
 * point of the design: during a Sleeper outage the retries must give up
 * in time for the fallback to answer. Fast failures (5xx, 429) return in
 * milliseconds and still get every retry well inside this budget; only
 * the hang-to-timeout case is cut, keeping the pair's worst case at the
 * ~30s it was before retries existed (one attempt can still be in flight
 * when the budget lapses). Callers with their own deadline pass it via
 * `retryDeadlineAtMs` instead.
 */
export const USER_LEAGUES_RETRY_BUDGET_MS = 15_000;

export type ReadUserLeaguesOptions = {
  /**
   * When false, a failed Sleeper refresh must not fall back to an expired
   * cache row. Membership / auth gates use this so stale league lists (and
   * stale NFL season selection) cannot authorize shared writes. Default true
   * preserves dashboard/draft reads.
   */
  allowStaleOnError?: boolean;
  /**
   * When true, a failed live NFL state refresh never falls back to the
   * cached state row, not even a still-fresh one. Scheduled dashboard
   * rebuilds use this: a cached week can be last week's, and publishing it
   * as new is the failure the rebuild exists to prevent.
   */
  requireLiveState?: boolean;
  /**
   * Absolute deadline shared by this read's Sleeper retries, including
   * the NFL state read a league read makes first. Defaults to now +
   * USER_LEAGUES_RETRY_BUDGET_MS.
   */
  retryDeadlineAtMs?: number;
};

export async function readNflState(
  fresh = false,
  options: Pick<ReadUserLeaguesOptions, "allowStaleOnError" | "requireLiveState" | "retryDeadlineAtMs"> = {},
): Promise<NflState> {
  const allowStaleOnError = options.allowStaleOnError !== false;
  const cached = await readCachedPayload(NFL_STATE_KEY);
  const parsed = cached ? parseNflState(cached.value) : null;
  if (!fresh && parsed && cached?.fresh) return parsed;
  try {
    const state = await fetchJsonWithRetry<{ season: string; week: number; season_type?: string }>(
      `${SLEEPER_BASE}/state/nfl`,
      { deadlineAtMs: options.retryDeadlineAtMs ?? Date.now() + USER_LEAGUES_RETRY_BUDGET_MS },
    );
    const next = parseNflState({
      season: Number(state.season),
      week: state.week,
      seasonType: state.season_type ?? "",
    });
    if (!next) throw new Error("Sleeper NFL state is unavailable");
    await writeCache(NFL_STATE_KEY, next);
    return next;
  } catch (err) {
    // Still-fresh state is fine after a refresh blip; expired state would pin
    // membership checks to a prior-season leagues endpoint. A caller that
    // requires live confirmation gets neither fallback.
    if (parsed && !options.requireLiveState && (cached?.fresh || allowStaleOnError)) return parsed;
    throw err;
  }
}

export async function readUserLeagues(
  sleeperUserId: string,
  fresh = false,
  options: ReadUserLeaguesOptions = {},
): Promise<UserLeagues> {
  const allowStaleOnError = options.allowStaleOnError !== false;
  // One retry deadline across the state read and this league read, so
  // the pair's retries stay inside a single budget (see the constant).
  const retryDeadlineAtMs = options.retryDeadlineAtMs ?? Date.now() + USER_LEAGUES_RETRY_BUDGET_MS;
  const state = await readNflState(fresh, { allowStaleOnError, retryDeadlineAtMs });
  const cacheKey = userLeaguesCacheKey(sleeperUserId, state.season);
  const cached = await readCachedPayload(cacheKey);
  const parsed = cached ? parseLeagueList(cached.value) : null;
  // An empty list is not cached as fresh: a user who just joined a league
  // should see it on the next request instead of waiting out the TTL.
  if (!fresh && parsed && cached?.fresh && parsed.length > 0) return { ...state, leagues: parsed };
  try {
    const leagues = await fetchJsonWithRetry<unknown>(
      `${SLEEPER_BASE}/user/${sleeperUserId}/leagues/nfl/${state.season}`,
      { deadlineAtMs: retryDeadlineAtMs },
    );
    const next = parseLeagueList(leagues);
    if (!next) throw new Error("Sleeper leagues are unavailable");
    await writeCache(cacheKey, next);
    return { ...state, leagues: next };
  } catch (err) {
    // Still-fresh cache is trustworthy even when the live refresh failed;
    // expired cache is only used when callers explicitly allow stale fallback.
    if (parsed && (cached?.fresh || allowStaleOnError)) return { ...state, leagues: parsed };
    throw err;
  }
}

function rosterSlots(rosters: SleeperRoster[]): RosterSlot[] {
  return rosters.map((roster) => ({
    ownerId: roster.owner_id ?? null,
    playerIds: (roster.players ?? []).filter((playerId): playerId is string => typeof playerId === "string"),
  }));
}

/**
 * Rosters for the viewer's leagues. A failed league is `rosters: null`
 * unless an older cache row can fill it. Callers decide whether every
 * league failing is an error.
 */
export async function readLeagueRosters(leagues: SleeperLeague[], fresh = false): Promise<LeagueRosters[]> {
  // One retry deadline for the whole batch: the fetches run in parallel,
  // and a Sleeper outage should degrade to the cache fills below, not
  // stack a full retry chain per league against the caller's deadline.
  const retryDeadlineAtMs = Date.now() + USER_LEAGUES_RETRY_BUDGET_MS;
  return Promise.all(leagues.map(async (league) => {
    const cacheKey = leagueRostersCacheKey(league.league_id);
    const cached = await readCachedPayload(cacheKey);
    const parsed = cached ? parseRosterCache(cached.value) : null;
    if (!fresh && parsed && cached?.fresh) {
      return { id: league.league_id, name: league.name, rosters: parsed };
    }
    try {
      const raw = await fetchJsonWithRetry<SleeperRoster[]>(`${SLEEPER_BASE}/league/${league.league_id}/rosters`, { deadlineAtMs: retryDeadlineAtMs });
      const rosters = rosterSlots(raw);
      await writeCache(cacheKey, { rosters });
      return { id: league.league_id, name: league.name, rosters };
    } catch (err) {
      console.error("[user-leagues] roster fetch failed", league.league_id, err instanceof Error ? err.message : err);
      if (parsed) return { id: league.league_id, name: league.name, rosters: parsed };
      return { id: league.league_id, name: league.name, rosters: null };
    }
  }));
}
