import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "../_lib/db.js";
import { captureServerError } from "../_lib/posthog.js";
import { proxyPostHogRequest } from "../_lib/posthog-proxy.js";
import {
  badRequest,
  BodyTooLargeError,
  forbidden,
  hasCronSecret,
  internalError,
  json,
  methodNotAllowed,
  payloadTooLarge,
  readJsonBody,
} from "../_lib/api-utils.js";
import {
  expireDashboardCaches,
  pfnTableKeys,
  stagedMatchupGradesSchema,
  stagedPfnTablesSchema,
  strengthOfScheduleEntrySchema,
  vegasProjectionPayloadSchema,
} from "../_lib/ingest-helpers.js";
import {
  buildPlayerNewsNameIndex,
  collectXNewsDrafts,
  filterDuplicateDrafts,
  resolveXNewsPlayer,
  retentionCutoff,
  xNewsBatchSchema,
  xNewsItemScope,
  type PlayerNewsNameIndex,
} from "../_lib/player-news-shared.js";
import { isInteractionBaitPost } from "../_lib/player-news-filters.js";
import {
  buildXNewsMentionNeedles,
  resolveXNewsPlayerIdsForItem,
  type XNewsMentionNeedle,
} from "../_lib/x-news-mentions.js";
import { loadNflPlayersMap } from "../_lib/nfl-players-cache.js";
import { type SleeperPlayer } from "../_lib/sleeper.js";
import {
  propLineSnapshotPayloadSchema,
  toPropLineSnapshotRows,
} from "../_lib/prop-line-snapshots.js";
import {
  normalizeSleeperPicksBoard,
  sleeperPicksCacheKey,
  sleeperPicksIngestSchema,
  type SleeperPicksBoard,
} from "../_lib/sleeper-picks.js";
import { decodeSourceCachePayload, encodeSourceCachePayload } from "../_lib/source-cache-payload.js";
import { publishSharedBoard } from "../_lib/shared-board-cache.js";
import { writePfnWeeklyCopies } from "../_lib/scoring-jobs.js";
import { readNflState } from "../_lib/user-leagues.js";

// Ingest payloads are batched provider dumps — cap at 8 MB (the api-utils
// default of 1 MB covers the user-facing routes).
const MAX_INGEST_BODY_BYTES = 8 * 1024 * 1024;

/**
 * POST /api/ingest/:target
 *   target = projections | matchup-grades | pfn-tables | player-news-x
 *            | prop-line-snapshots
 *
 * Single function replacing the three deferred ingest routes to stay within
 * Vercel's function budget. The pipeline POSTs staged JSON directly in the
 * request body; auth is `Authorization: Bearer <CRON_SECRET>` (shared with
 * the props pipeline). URLs are unchanged from the deferred design, so the
 * pipeline contract is untouched.
 *
 * - projections:    upserts `vegas_projection_snapshots`
 *                   (`{season}:{week}:{source}` — one row per source, so a
 *                   First Down board and a Vegas board for the same week
 *                   coexist), skips when that source's existing snapshot
 *                   has a newer `builtAt`, busts the dashboard cache on
 *                   commit.
 * - matchup-grades: writes `strength-of-schedule-v1:{league_id}` rows to
 *                   `source_cache`, skips leagues with a newer stored
 *                   `computedAt`, busts the dashboard cache on commit.
 * - pfn-tables:     writes `pfn:{tableKey}` rows to `source_cache` for the
 *                   4 PFN tables.
 * - player-news-x:  upserts shared player-news rows from X. Player scope
 *                   dedupes by post_id + player_id (roundups fan out).
 *                   Team/league scopes store one row with player_id null
 *                   (dedupe by post_id + scope, plus team for team scope).
 *                   Insert uses bare ON CONFLICT DO NOTHING (all unique
 *                   indexes), then refreshes `tags` and `media` by id so
 *                   dynasty / source-role tags and late-arriving attachments
 *                   from a resent item survive. Unknown tags are dropped at
 *                   validation (item still accepted). Optional `media`
 *                   attachments (image/video urls, max 4) store on the row and
 *                   render on the news card; invalid entries drop like
 *                   unknown tags. Producers
 *                   should send Sleeper `player_id` when known; `player_name`
 *                   (+ optional `team`) is a fallback. Last-name-only names
 *                   require `team` or the item is dropped. Optional
 *                   `source_priority` (0-100) marks high-value accounts; it
 *                   becomes the row's `score` only when `score` is absent,
 *                   feeding ticker sort/prominence without overriding
 *                   per-post scoring.
 * - prop-line-snapshots: inserts dated consensus prop-line rows into
 *                   `prop_line_snapshots` (line-movement history).
 * - sleeper-picks:  stores the normalized Sleeper Picks NFL board as one
 *                   `sleeper-picks:{season}:{week}` source_cache row (the
 *                   Monitor props table's Sleeper reference column).
 */

// ---------------------------------------------------------------------------
// projections
// ---------------------------------------------------------------------------

async function handleProjections(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = vegasProjectionPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid projections payload.", parsed.error.issues);
  }
  const payload = parsed.data;

  const snapshotId = `${payload.season}:${payload.week}:${payload.source}`;
  const builtAt = new Date(payload.built_at);
  const currentRows = await db
    .select()
    .from(schema.vegasProjectionSnapshots)
    .where(eq(schema.vegasProjectionSnapshots.id, snapshotId))
    .limit(1);
  const current = currentRows[0];

  if (current && current.builtAt.getTime() > builtAt.getTime()) {
    return json({
      ok: true,
      status: "ignored",
      season: payload.season,
      week: payload.week,
      savedProjections: 0,
    });
  }

  if (!current || current.builtAt.getTime() < builtAt.getTime()) {
    const storedAt = new Date();
    await db.insert(schema.vegasProjectionSnapshots).values({
      id: snapshotId,
      season: payload.season,
      week: payload.week,
      builtAt,
      source: payload.source,
      payload: JSON.stringify(payload),
      storedAt,
    }).onConflictDoUpdate({
      target: schema.vegasProjectionSnapshots.id,
      set: {
        builtAt,
        source: payload.source,
        payload: JSON.stringify(payload),
        storedAt,
      },
    });
    // Bust global + per-user dashboard caches so the next read rebuilds.
    await expireDashboardCaches();
  }

  return json({
    ok: true,
    status: "committed",
    season: payload.season,
    week: payload.week,
    savedProjections: payload.projections.length,
  });
}

// ---------------------------------------------------------------------------
// matchup-grades
// ---------------------------------------------------------------------------

const STRENGTH_OF_SCHEDULE_CACHE_PREFIX = "strength-of-schedule-v1";

async function handleMatchupGrades(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = stagedMatchupGradesSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid matchup-grades payload.", parsed.error.issues);
  }
  const payload = parsed.data;

  let committed = 0;
  for (const league of payload.leagues) {
    const cacheKey = `${STRENGTH_OF_SCHEDULE_CACHE_PREFIX}:${league.league_id}`;
    const entry = strengthOfScheduleEntrySchema.parse({
      leagueId: league.league_id,
      season: payload.season,
      throughWeek: league.through_week,
      computedAt: league.computed_at,
      table: league.table,
    });
    const existingRows = await db
      .select()
      .from(schema.sourceCache)
      .where(eq(schema.sourceCache.cacheKey, cacheKey))
      .limit(1);
    const existing = existingRows[0];
    if (existing) {
      try {
        const prev = decodeSourceCachePayload(existing.payload) as { computedAt?: string };
        if (
          prev.computedAt &&
          new Date(prev.computedAt).getTime() >= new Date(league.computed_at).getTime()
        ) {
          continue; // a newer or equal build is already stored
        }
      } catch {
        // Fall through to commit on malformed existing payload.
      }
    }
    const fetchedAt = new Date(league.computed_at);
    const encoded = encodeSourceCachePayload(entry);
    await db
      .insert(schema.sourceCache)
      .values({ cacheKey, payload: encoded, fetchedAt })
      .onConflictDoUpdate({
        target: schema.sourceCache.cacheKey,
        set: { payload: encoded, fetchedAt },
      });
    committed += 1;
  }

  const status = committed > 0 ? ("committed" as const) : ("ignored" as const);
  if (status === "committed") {
    await expireDashboardCaches();
  }

  return json({
    ok: true,
    status,
    season: payload.season,
    throughWeek: payload.through_week,
    leagues: committed,
  });
}

// ---------------------------------------------------------------------------
// pfn-tables
// ---------------------------------------------------------------------------

async function handlePfnTables(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = stagedPfnTablesSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid PFN tables payload.", parsed.error.issues);
  }
  const payload = parsed.data;

  const fetchedAt = new Date(payload.fetched_at);
  const weeklyTables: Record<string, unknown> = {};
  for (const tableKey of pfnTableKeys) {
    const table = payload.tables[tableKey];
    const stored = {
      fetched_at: payload.fetched_at,
      label: table.label,
      columns: table.columns,
      column_labels: table.column_labels,
      rows: table.rows,
    };
    weeklyTables[tableKey] = stored;
    const cacheKey = `pfn:${tableKey}`;
    const encoded = encodeSourceCachePayload(stored);
    await db.insert(schema.sourceCache).values({
      cacheKey,
      payload: encoded,
      fetchedAt,
    }).onConflictDoUpdate({
      target: schema.sourceCache.cacheKey,
      set: { payload: encoded, fetchedAt },
    });
  }

  // Immutable weekly copies for calibration (never overwritten).
  let weeklyKeys: string[] = [];
  try {
    const state = await readNflState(false);
    const weekly = await writePfnWeeklyCopies({
      season: state.season,
      week: state.week,
      fetchedAt,
      tables: weeklyTables,
      tableKeys: pfnTableKeys,
    });
    weeklyKeys = weekly.wrote;
  } catch (err) {
    console.error("[ingest/pfn-tables] weekly copy failed", err instanceof Error ? err.message : err);
  }

  return json({
    ok: true,
    status: "committed",
    fetched_at: payload.fetched_at,
    tables: [...pfnTableKeys],
    weeklyCopies: weeklyKeys,
  });
}

// ---------------------------------------------------------------------------
// route
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// player-news-x
// ---------------------------------------------------------------------------

function playerLabel(player: SleeperPlayer): string {
  return player.full_name ?? [player.first_name, player.last_name].filter(Boolean).join(" ");
}

async function loadPlayerNameIndex() {
  const players = await loadNflPlayersMap(false);
  const entries = [];
  for (const [playerId, player] of Object.entries(players)) {
    const name = playerLabel(player);
    if (!name) continue;
    entries.push({
      playerId,
      player: name,
      team: player.team ?? "FA",
      firstName: player.first_name ?? null,
      lastName: player.last_name ?? null,
    });
  }
  const index = buildPlayerNewsNameIndex(entries);
  const mentionNeedles = buildXNewsMentionNeedles(entries, index);
  return { index, mentionNeedles };
}

async function handlePlayerNewsX(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = xNewsBatchSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid player-news-x payload.", parsed.error.issues);
  }

  // Drop interaction-bait posts (polls, "would you rather", vote/RT bait)
  // before any resolution work; a bait-only batch may not need the index.
  const items = parsed.data.items.filter((item) => !isInteractionBaitPost(item.text));
  const filteredBait = parsed.data.items.length - items.length;

  // Team/league scopes do not resolve players — skip the Sleeper index so a
  // cache miss cannot 502 a team/league-only batch.
  const needsPlayerIndex = items.some((item) => xNewsItemScope(item) === "player");
  let index: PlayerNewsNameIndex | null = null;
  let mentionNeedles: XNewsMentionNeedle[] = [];
  if (needsPlayerIndex) {
    try {
      const loaded = await loadPlayerNameIndex();
      index = loaded.index;
      mentionNeedles = loaded.mentionNeedles;
    } catch {
      return json({ ok: false, error: "Sleeper player data is temporarily unavailable." }, 502);
    }
  }

  // Player scope expands text mentions; team/league write one row each
  // (player_id null) without attach/fan-out.
  const playerIndex = index;
  const playerNeedles = mentionNeedles;
  const { drafts, unresolved } = collectXNewsDrafts(
    items,
    (item) => {
      if (!playerIndex) return [];
      return resolveXNewsPlayerIdsForItem(
        item,
        playerIndex,
        playerNeedles,
        resolveXNewsPlayer,
      );
    },
    (playerId) => playerIndex?.byId.get(playerId) ?? null,
  );

  const unique = filterDuplicateDrafts(drafts);
  const countByScope = (scope: "player" | "team" | "league") =>
    unique.filter((draft) => draft.scope === scope).length;
  const resolvedPlayer = countByScope("player");
  const resolvedTeam = countByScope("team");
  const resolvedLeague = countByScope("league");

  let inserted = 0;
  let insertedPlayer = 0;
  let insertedTeam = 0;
  let insertedLeague = 0;
  for (let offset = 0; offset < unique.length; offset += 100) {
    const chunk = unique.slice(offset, offset + 100).map((draft) => ({
      id: draft.id,
      playerId: draft.playerId,
      player: draft.player,
      team: draft.team,
      change: draft.change,
      newsType: draft.newsType,
      roleContext: draft.roleContext,
      source: draft.source,
      sourceLabel: draft.sourceLabel,
      sourceUrl: draft.sourceUrl,
      author: draft.author,
      externalId: draft.externalId,
      publishedAt: draft.publishedAt,
      signal: draft.signal,
      score: draft.score,
      tags: draft.tags,
      scope: draft.scope,
      media: draft.media,
      createdAt: new Date(),
    }));
    const result = await db
      .insert(schema.sharedPlayerNews)
      .values(chunk)
      // Bare ON CONFLICT skips every unique index (PK, url+player, external+player,
      // team/league). PK-only DO UPDATE would leave url/external collisions
      // unhandled and abort the whole chunk.
      .onConflictDoNothing()
      .returning({
        id: schema.sharedPlayerNews.id,
        scope: schema.sharedPlayerNews.scope,
      });
    inserted += result.length;
    for (const row of result) {
      switch (row.scope) {
        case "player":
          insertedPlayer += 1;
          break;
        case "team":
          insertedTeam += 1;
          break;
        case "league":
          insertedLeague += 1;
          break;
        default: {
          const _exhaustive: never = row.scope;
          void _exhaustive;
          break;
        }
      }
    }
    // Refresh tags + media by deterministic id so resent X items (same id,
    // skipped by ON CONFLICT) still pick up source-role / dynasty tags and
    // late-arriving or corrected media. One statement per chunk; no-ops when
    // the id was never inserted (e.g. url-only collision with a different id).
    const refreshPayload = chunk.map((row) => ({
      id: row.id,
      tags: row.tags,
      media: row.media,
    }));
    await db.execute(sql`
      UPDATE shared_player_news AS spn
      SET tags = v.tags, media = v.media
      FROM jsonb_to_recordset(${JSON.stringify(refreshPayload)}::jsonb)
        AS v(id text, tags text[], media jsonb)
      WHERE spn.id = v.id
    `);
  }

  const cutoff = retentionCutoff();
  const purged = await db
    .delete(schema.sharedPlayerNews)
    .where(
      or(
        and(
          sql`${schema.sharedPlayerNews.publishedAt} is not null`,
          lt(schema.sharedPlayerNews.publishedAt, cutoff),
        ),
        and(
          isNull(schema.sharedPlayerNews.publishedAt),
          lt(schema.sharedPlayerNews.createdAt, cutoff),
        ),
      ),
    )
    .returning({ id: schema.sharedPlayerNews.id });

  const unresolvedSamples = unresolved.slice(0, 10);
  if (unresolvedSamples.length > 0) {
    console.warn(
      "[ingest/player-news-x] unresolved samples",
      unresolved.length,
      unresolvedSamples,
    );
  }

  return json({
    ok: true,
    status: "committed",
    received: parsed.data.items.length,
    filteredBait,
    resolved: unique.length,
    inserted,
    duplicates: Math.max(0, unique.length - inserted),
    unresolved: unresolved.length,
    unresolvedSamples,
    purged: purged.length,
    resolvedPlayer,
    resolvedTeam,
    resolvedLeague,
    insertedPlayer,
    insertedTeam,
    insertedLeague,
  });
}

// ---------------------------------------------------------------------------
// prop-line-snapshots
// ---------------------------------------------------------------------------

async function handlePropLineSnapshots(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = propLineSnapshotPayloadSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid prop-line-snapshots payload.", parsed.error.issues);
  }

  let nameIndex: Awaited<ReturnType<typeof loadPlayerNameIndex>>["index"];
  try {
    ({ index: nameIndex } = await loadPlayerNameIndex());
  } catch {
    return json({ ok: false, error: "Sleeper player data is temporarily unavailable." }, 502);
  }

  const { rows, unresolved, skippedDuplicates } = toPropLineSnapshotRows(
    parsed.data,
    nameIndex.byName,
  );

  let inserted = 0;
  for (let offset = 0; offset < rows.length; offset += 500) {
    const chunk = rows.slice(offset, offset + 500);
    const result = await db
      .insert(schema.propLineSnapshots)
      .values(chunk)
      .onConflictDoNothing()
      .returning({
        playerId: schema.propLineSnapshots.playerId,
        stat: schema.propLineSnapshots.stat,
      });
    inserted += result.length;
  }

  return json({
    ok: true,
    status: "committed",
    season: parsed.data.season,
    week: parsed.data.week,
    received: parsed.data.consensus.length,
    resolved: rows.length,
    inserted,
    duplicates: Math.max(0, rows.length - inserted) + skippedDuplicates,
    unresolved: unresolved.length,
    unresolvedSamples: unresolved.slice(0, 10),
  });
}

async function handleSleeperPicks(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await readJsonBody(req, MAX_INGEST_BODY_BYTES);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return payloadTooLarge();
    return badRequest("Request body must be valid JSON.");
  }

  const parsed = sleeperPicksIngestSchema.safeParse(body);
  if (!parsed.success) {
    return badRequest("Invalid sleeper-picks payload.", parsed.error.issues);
  }
  const payload = parsed.data;

  const lines = normalizeSleeperPicksBoard(payload.lines);
  const board: SleeperPicksBoard = { pulledAt: payload.pulled_at, lines };
  const cacheKey = sleeperPicksCacheKey(payload.season, payload.week);
  const fetchedAt = new Date(payload.pulled_at);
  const encoded = encodeSourceCachePayload(board);
  const committed = await db
    .insert(schema.sourceCache)
    .values({ cacheKey, payload: encoded, fetchedAt })
    .onConflictDoUpdate({
      target: schema.sourceCache.cacheKey,
      set: { payload: encoded, fetchedAt },
      // The raw sql parameter bypasses the column's type mapping, so the
      // driver serializes it as a string and a Date instance throws at bind
      // time (Buffer.byteLength on a Date). Pass the ISO string; Postgres
      // casts it to timestamptz for the comparison.
      setWhere: sql`${schema.sourceCache.fetchedAt} < ${fetchedAt.toISOString()}`,
    })
    .returning({ cacheKey: schema.sourceCache.cacheKey });
  if (committed.length === 0) {
    return json({ ok: true, status: "skipped", reason: "stale_source", season: payload.season, week: payload.week });
  }

  // Runtime Cache publication happens only after the durable row committed;
  // a cache failure can never fail the ingest.
  const published = await publishSharedBoard(
    "sleeper-picks",
    `${payload.season}:${payload.week}`,
    board,
    fetchedAt.getTime(),
  );

  return json({
    ok: true,
    status: "committed",
    season: payload.season,
    week: payload.week,
    received: payload.lines.length,
    stored: lines.length,
    sharedCache: published.published ? "published" : published.reason,
  });
}

export async function POST(req: Request): Promise<Response> {
  const url = new URL(req.url, "https://localhost");
  // The PostHog first-party proxy is the one unauthenticated ingest route:
  // the browser SDK carries the public project key in its payloads, exactly
  // as it would when sending to PostHog directly. The branch keys on the
  // __ph query param the rewrite adds, not the pathname: a rewritten
  // function request keeps the original /ingest/... pathname (the same
  // reason api/dashboard.ts routes its section rewrite on __section).
  if (url.searchParams.has("__ph")) return await proxyPostHogRequest(req);
  if (!hasCronSecret(req)) return forbidden("Invalid or missing webhook secret.");
  try {
    if (url.pathname.endsWith("/projections")) return await handleProjections(req);
    if (url.pathname.endsWith("/matchup-grades")) return await handleMatchupGrades(req);
    if (url.pathname.endsWith("/pfn-tables")) return await handlePfnTables(req);
    if (url.pathname.endsWith("/player-news-x")) return await handlePlayerNewsX(req);
    if (url.pathname.endsWith("/prop-line-snapshots")) return await handlePropLineSnapshots(req);
    if (url.pathname.endsWith("/sleeper-picks")) return await handleSleeperPicks(req);
    return json({ ok: false, error: "Unknown ingest target." }, 404);
  } catch (err) {
    await captureServerError(err, {
      route: "ingest",
      target: url.pathname.split("/").pop() ?? "unknown",
    });
    return internalError(err);
  }
}

export async function GET(req: Request): Promise<Response> {
  const url = new URL(req.url, "https://localhost");
  if (url.searchParams.has("__ph")) return await proxyPostHogRequest(req);
  return methodNotAllowed(["POST"]);
}
