import { z } from "zod";
import { and, asc, desc, eq, gte, inArray, lte } from "drizzle-orm";
import { db, schema } from "./db.js";
import {
  badRequest,
  forbidden,
  internalError,
  json,
  unauthorized,
} from "./api-utils.js";
import { resolveSleeperUserId } from "./auth.js";
import { viewerUsesValueHistoryFormat } from "./viewer-league-access.js";
import {
  extendSparseValueHistoryThroughToday,
  FANTASY_CALC_SNAPSHOT_PRESETS,
  fantasyCalcHistoryUrl,
  fetchValidatedFantasyCalcHistory,
  historySnapshotRowsFromPoints,
  isRedraftFormatKey,
  resolveFantasyCalcSnapshotFormatKey,
  startOfUtcDay,
  upsertPlayerValueSnapshots,
  utcDateKey,
  VALUE_HISTORY_CHART_MIN_DATE,
} from "./player-value-history.js";
import { isNflValueHistoryInSeason } from "./season-week.js";
import {
  fetchJson,
  type FantasyCalcRow,
} from "./sleeper.js";
import { readNflState } from "./user-leagues.js";

/**
 * GET /api/value-history?formatKey=&playerIds=a,b,c
 * (served via /api/data/value-history; old URL rewritten in vercel.json)
 *
 * Replaces `getValueHistory`. Returns FantasyCalc value time series per
 * player from `VALUE_HISTORY_CHART_MIN_DATE` through today, backfilling from
 * the FantasyCalc API when the stored snapshots are stale. In-season (and
 * dynasty year-round) stale means latest snapshot older than yesterday; during
 * the NFL offseason redraft formats only require any prior snapshot because
 * the daily cron skips unchanged values.
 *
 * Requires a signed-in user with a linked Sleeper account. Responses are
 * cached in-process for the UTC day and sent with private HTTP cache headers
 * (values update once daily).
 *
 * Query params:
 * - formatKey (required): league season-long format key; mapped to the nearest
 *   FantasyCalc snapshot preset when it is not an exact preset key
 * - playerIds (required): comma-separated Sleeper player IDs, max 24
 */

const querySchema = z.object({
  formatKey: z.string().min(1),
  playerIds: z.array(z.string().min(1)).max(24).min(1),
});

const valueHistoryResponse = z.object({
  series: z.array(z.object({
    playerId: z.string(),
    name: z.string(),
    position: z.string(),
    points: z.array(z.object({ date: z.string(), value: z.number().int() })),
  })),
  formatKey: z.string(),
});

export type ValueHistory = z.infer<typeof valueHistoryResponse>;

type CacheEntry = {
  expiresAt: number;
  body: ValueHistory;
};

/** In-process cache; keyed per UTC day so daily value refreshes invalidate. */
const valueHistoryCache = new Map<string, CacheEntry>();
const VALUE_HISTORY_CACHE_MAX_ENTRIES = 500;

const VALUE_HISTORY_HTTP_CACHE_SECONDS = 60 * 60; // 1 hour
// Time allowed for request-time history backfills. One in-flight fetch may run
// on past it (two 15s attempts), which still fits the 60s function limit.
const VALUE_HISTORY_REQUEST_BACKFILL_BUDGET_MS = 20_000;

function endOfUtcDayMs(now: Date): number {
  const end = startOfUtcDay(now);
  end.setUTCDate(end.getUTCDate() + 1);
  return end.getTime();
}

function cacheKeyFor(formatKey: string, playerIds: string[], dayKey: string): string {
  return `${dayKey}|${formatKey}|${[...playerIds].sort().join(",")}`;
}

function cachedResponse(body: ValueHistory): Response {
  return json(body, 200, {
    "Cache-Control": `private, max-age=${VALUE_HISTORY_HTTP_CACHE_SECONDS}`,
  });
}

/** Drop expired entries and enforce a hard size cap before inserting. */
function setValueHistoryCache(cacheKey: string, entry: CacheEntry): void {
  const nowMs = Date.now();
  for (const [key, cached] of valueHistoryCache) {
    if (cached.expiresAt <= nowMs) valueHistoryCache.delete(key);
  }
  if (valueHistoryCache.size >= VALUE_HISTORY_CACHE_MAX_ENTRIES) {
    const oldest = valueHistoryCache.keys().next().value;
    if (oldest !== undefined) valueHistoryCache.delete(oldest);
  }
  valueHistoryCache.set(cacheKey, entry);
}

export async function handleValueHistory(req: Request): Promise<Response> {
  try {
    const sleeperUserId = await resolveSleeperUserId(req);
    if (!sleeperUserId) return unauthorized("Sign in required.");

    const url = new URL(req.url, "https://localhost");
    const rawPlayerIds = url.searchParams.get("playerIds") ?? "";
    const parsed = querySchema.safeParse({
      formatKey: url.searchParams.get("formatKey") ?? undefined,
      playerIds: rawPlayerIds.split(",").map((id) => id.trim()).filter(Boolean),
    });
    if (!parsed.success) return badRequest("Invalid query params", parsed.error.issues);
    if (!(await viewerUsesValueHistoryFormat(sleeperUserId, parsed.data.formatKey))) {
      return forbidden("Format is not used by one of your leagues.");
    }
    const playerIds = parsed.data.playerIds;
    const formatKey = resolveFantasyCalcSnapshotFormatKey(parsed.data.formatKey);

    const now = new Date();
    const dayKey = utcDateKey(startOfUtcDay(now));
    const cacheKey = cacheKeyFor(formatKey, playerIds, dayKey);
    const cached = valueHistoryCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cachedResponse(cached.body);
    }

    const yesterdayDate = startOfUtcDay(now);
    yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
    const yesterday = utcDateKey(yesterdayDate);
    const latestSnapshotRows = await db
      .select({
        playerId: schema.playerValueSnapshots.playerId,
        snapshotDate: schema.playerValueSnapshots.snapshotDate,
      })
      .from(schema.playerValueSnapshots)
      .where(and(
        eq(schema.playerValueSnapshots.formatKey, formatKey),
        inArray(schema.playerValueSnapshots.playerId, playerIds),
      ))
      .orderBy(desc(schema.playerValueSnapshots.snapshotDate));
    const latestSnapshotByPlayer = new Map<string, string>();
    const storedSnapshotDays = new Set<string>();
    for (const row of latestSnapshotRows) {
      storedSnapshotDays.add(`${row.playerId}|${row.snapshotDate}`);
      if (!latestSnapshotByPlayer.has(row.playerId)) {
        latestSnapshotByPlayer.set(row.playerId, row.snapshotDate);
      }
    }
    // Offseason redraft cron skips unchanged values, so a multi-day-old
    // latest row can still be fresh. Dynasty and in-season still need ≥ yesterday.
    let requireRecentDaily = true;
    if (isRedraftFormatKey(formatKey)) {
      try {
        const state = await readNflState();
        requireRecentDaily = isNflValueHistoryInSeason(state.seasonType);
      } catch {
        // Fail closed: keep the yesterday freshness bar if NFL state is down.
        requireRecentDaily = true;
      }
    }
    const stalePlayerIds = playerIds.filter((playerId) => {
      const latest = latestSnapshotByPlayer.get(playerId);
      if (!latest) return true;
      if (!requireRecentDaily) return false;
      return latest < yesterday;
    });
    const preset = FANTASY_CALC_SNAPSHOT_PRESETS.find(({ format }) => format.key === formatKey);
    let backfillFailed = false;
    if (preset && stalePlayerIds.length > 0) {
      try {
        const currentRows = await fetchJson<FantasyCalcRow[]>(preset.url);
        const selected = currentRows.filter(
          (row) => row.player?.sleeperId
            && stalePlayerIds.includes(row.player.sleeperId)
            && typeof row.player.id === "number",
        );
        const cutoff = startOfUtcDay(now);
        cutoff.setUTCDate(cutoff.getUTCDate() - 29);
        const minSnapshotDate = utcDateKey(cutoff);
        // One request at a time, each checked as a whole: FantasyCalc scrambles
        // history dates under concurrency (see VALUE_HISTORY_BACKFILL_CONCURRENCY).
        // The loop is bounded so a large stale batch cannot run past the
        // function limit; each player's rows are saved as they complete so a
        // cut-off request still leaves less work for the next one.
        const backfillDeadline = Date.now() + VALUE_HISTORY_REQUEST_BACKFILL_BUDGET_MS;
        for (const row of selected) {
          const playerId = row.player?.sleeperId;
          const fantasyCalcId = row.player?.id;
          if (!playerId || typeof fantasyCalcId !== "number") continue;
          if (Date.now() >= backfillDeadline) {
            backfillFailed = true;
            break;
          }
          try {
            const history = await fetchValidatedFantasyCalcHistory(
              fantasyCalcHistoryUrl(preset.format, fantasyCalcId),
              { now, maxAttempts: 2 },
            );
            const built = historySnapshotRowsFromPoints({
              formatKey,
              playerId,
              playerName: row.player?.name ?? playerId,
              position: row.player?.position ?? "",
              points: history.historicalValues ?? [],
              minSnapshotDate,
              now,
            }).rows;
            // Fill missing days only; a day the daily job already stored keeps its value.
            await upsertPlayerValueSnapshots(built.filter((point) => !storedSnapshotDays.has(`${point.playerId}|${point.snapshotDate}`)));
          } catch {
            backfillFailed = true;
          }
        }
      } catch {
        // Stored daily snapshots still provide an honest partial history.
        backfillFailed = true;
      }
    }

    const today = dayKey;
    const rows = await db
      .select({
        snapshotDate: schema.playerValueSnapshots.snapshotDate,
        playerId: schema.playerValueSnapshots.playerId,
        playerName: schema.playerValueSnapshots.playerName,
        position: schema.playerValueSnapshots.position,
        value: schema.playerValueSnapshots.value,
      })
      .from(schema.playerValueSnapshots)
      .where(and(
        eq(schema.playerValueSnapshots.formatKey, formatKey),
        inArray(schema.playerValueSnapshots.playerId, playerIds),
        gte(schema.playerValueSnapshots.snapshotDate, VALUE_HISTORY_CHART_MIN_DATE),
        lte(schema.playerValueSnapshots.snapshotDate, today),
      ))
      .orderBy(asc(schema.playerValueSnapshots.snapshotDate));

    const grouped = new Map<string, typeof rows>();
    for (const row of rows) {
      const group = grouped.get(row.playerId) ?? [];
      group.push(row);
      grouped.set(row.playerId, group);
    }

    const body = valueHistoryResponse.parse({
      formatKey,
      series: playerIds.flatMap((playerId) => {
        const history = grouped.get(playerId);
        if (!history?.length) return [];
        const latest = history[history.length - 1];
        if (!latest) return [];
        const points = extendSparseValueHistoryThroughToday(
          history.map((row) => ({ date: row.snapshotDate, value: row.value })),
          today,
          // Offseason redraft stores only on change; carry the last value to today.
          !requireRecentDaily,
        );
        return [{
          playerId,
          name: latest.playerName,
          position: latest.position,
          points,
        }];
      }),
    });

    // A failed backfill leaves a partial series: serve it, but let the next request try again.
    if (backfillFailed) return json(body, 200, { "Cache-Control": "private, no-store" });
    setValueHistoryCache(cacheKey, { body, expiresAt: endOfUtcDayMs(now) });
    return cachedResponse(body);
  } catch (err) {
    return internalError(err);
  }
}
