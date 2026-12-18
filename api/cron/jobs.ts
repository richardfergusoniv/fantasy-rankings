import {
  badRequest,
  forbidden,
  hasCronSecret,
  internalError,
  json,
  methodNotAllowed,
} from "../_lib/api-utils.js";
import {
  BUILD_DEADLINE_MS,
  buildUserDashboard,
  loadOrBuildUserDashboard,
  readGlobalDashboardSnapshot,
  refreshFantasyCalcCache,
  writeGlobalDashboardSnapshot,
} from "../_lib/dashboard-build.js";
import { readOwnerSleeperUserId } from "../_lib/auth.js";
import { captureServerError } from "../_lib/posthog.js";
import {
  backfillPickValueHistoryBatch,
  backfillValueHistoryBatch,
  VALUE_HISTORY_BACKFILL_DEFAULT_LIMIT,
} from "../_lib/player-value-history.js";
import { refreshNflPlayersCache } from "../_lib/nfl-players-cache.js";
import { pruneRateLimitBuckets } from "../_lib/chat-rate-limit.js";
import { withDeadline } from "../_lib/sleeper.js";
import { refreshTeamSituationalSnapshot } from "../_lib/team-situational.js";
import { refreshChartExtrasSnapshot } from "../_lib/nflverse-chart-extras.js";
import { refreshPlayerInsightsSnapshot } from "../_lib/player-insights.js";
import { backfillProjectionAccuracy, finalizeProjectionAccuracy } from "../_lib/finalize-accuracy.js";
import {
  runScoringDecisionSnapshot,
  runScoringWeightsRefit,
  snapshotSleeperTrendingWeekly,
} from "../_lib/scoring-jobs.js";
import { loadXProducerPrioritySet } from "../_lib/x-producer-priority.js";
import { refreshArticleFeeds } from "../_lib/article-feeds.js";

/**
 * GET /api/cron/jobs?job=rebuild-dashboard[&user=<allowlisted sleeper id>] | refresh-fantasycalc | read-dashboard-snapshot | refresh-team-situational | refresh-chart-extras | refresh-player-insights | refresh-nfl-players | backfill-value-history | backfill-pick-value-history | finalize-accuracy | snapshot-sleeper-trending | scoring-decision-snapshot | scoring-weights-refit | x-producer-priority | refresh-article-feeds
 *
 * One function for the scheduled jobs (Vercel's 12-function budget).
 * Vercel Cron invokes with GET; auth is `Authorization: Bearer <CRON_SECRET>`
 * (same secret the pipeline webhooks use).
 *
 * - rebuild-dashboard: rebuilds the owner's dashboard and writes the stored
 *   snapshot. Client routes do not serve that snapshot to signed-out
 *   visitors. Schedule this AFTER the daily props pull and the fantasycalc
 *   refresh so the snapshot lands on the freshest inputs.
 * - refresh-fantasycalc: refreshes the daily FantasyCalc preset cache that
 *   dashboard builds read instead of hitting the FantasyCalc API 12x each,
 *   and appends today's values into `player_value_snapshots` for every
 *   ranked player (and dynasty draft pick) in each fetched preset.
 * - read-dashboard-snapshot: returns the stored snapshot for the props
 *   verifier. It is not a public read; the cron secret is required, and the
 *   body is the same dashboard the rebuild just wrote.
 * - refresh-team-situational: scrapes Sportskeeda third-down / red-zone TD
 *   rates into `team-situational-stats-2026`. Requires ≥30 teams before
 *   replacing cache; keeps the last valid snapshot on failure.
 * - refresh-chart-extras: rebuilds compact nflverse snap / red-zone / PROE
 *   metrics for Charts presets into `nflverse-chart-extras-2026-v1`.
 * - refresh-player-insights: rebuilds expected points, Next Gen Stats,
 *   depth-chart ranks, and the dashboard analytics precompute into
 *   `player-insights-2026-v1`. Keeps the last snapshot when a pull is thin.
 * - refresh-nfl-players: pulls Sleeper `/players/nfl`, stores a compact
 *   team/status roster map in `nfl-players-roster-v1` (not the full dump),
 *   and keeps the previous snapshot when the pull is thin or fails.
 * - backfill-value-history: one-time / resumable FantasyCalc player history
 *   pull into `player_value_snapshots`. Fetches are sequential with retries
 *   and whole-response date validation; failed player×format ids are listed
 *   in `failedItems`. Query params: `offset` (default 0), `limit` (default
 *   20, max 40). Repeat with `nextOffset` until `done`.
 * - backfill-pick-value-history: one-time / resumable dynasty draft-pick
 *   history pull (FantasyCalc `PICK` / `FP_*` ids) from 2026-01-01 forward.
 *   Same `offset` / `limit` / `nextOffset` contract as player backfill;
 *   dynasty presets only; batched upserts with no full-table verification
 *   reads. Invoke manually until `done` — do not schedule against production
 *   without pacing.
 * - finalize-accuracy[&backfill=1]: Tuesday refill of last week's projection_accuracy
 *   actuals from Sleeper weekly stats (PPR for the PPFD league).
 * - snapshot-sleeper-trending: weekly Sleeper adds/drops into source_cache
 *   keyed sleeper-trending:{season}-w{week} (168h lookback).
 * - scoring-decision-snapshot: Saturday decision-time marker / snapshot hook.
 * - scoring-weights-refit: Tuesday-night candidate weights + promote guardrails.
 * - x-producer-priority: returns the X push producer priority player_id set
 *   (owner-league roster ids ∪ active search_rank ≤ 300). Read-only; for the
 *   external X ingest routine. Prefer sending Sleeper player_id on ingest.
 * - refresh-article-feeds: polls configured RSS/Atom feeds, filters headlines,
 *   matches players, and writes source='article' rows to shared_player_news.
 *   Idempotent (ETag + unique indexes). Scheduled from GitHub Actions.
 */

/** Sleeper user ids the rebuild job may refresh besides the owner (comma-separated env var). */
function readExtraRebuildUserIds(): Set<string> {
  return new Set(
    (process.env.REBUILD_EXTRA_SLEEPER_USER_IDS ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );
}

async function handleRebuildDashboard(url: URL): Promise<Response> {
  const requestedUser = url.searchParams.get("user")?.trim();
  if (requestedUser) {
    // An explicitly allowlisted extra user (e.g. a league-mate whose cache
    // should refresh on the daily schedule without opening the app).
    if (!readExtraRebuildUserIds().has(requestedUser)) {
      return forbidden("Requested user is not on the rebuild allowlist.");
    }
    // The guarded user-load path: the cross-instance lease dedupes a build
    // already running elsewhere, and the publish guard refuses to overwrite
    // the user's existing snapshot with an incomplete build. A failed build
    // falls back to the stored snapshot instead of writing over it.
    const loaded = await loadOrBuildUserDashboard(requestedUser, true, null, { requireFreshNflState: true });
    return json({
      ok: !loaded.fellBack,
      job: "rebuild-dashboard",
      user: requestedUser,
      status: loaded.dashboard.status,
      fellBack: loaded.fellBack,
      season: loaded.dashboard.season,
      week: loaded.dashboard.week,
      leagues: loaded.dashboard.leagues.length,
      asOf: loaded.dashboard.asOf,
      errors: loaded.dashboard.sourceErrors,
    });
  }
  const ownerId = readOwnerSleeperUserId();
  if (!ownerId) {
    console.error("[cron] OWNER_SLEEPER_USER_ID is not set");
    return json({ ok: false, error: "Owner Sleeper user is not configured." }, 500);
  }
  const buildPromise = buildUserDashboard(ownerId, true, { requireFreshNflState: true });
  buildPromise.catch(() => undefined);
  const dashboard = await withDeadline(buildPromise, BUILD_DEADLINE_MS);
  // An empty rebuild (e.g. every per-league roster fetch failed) must not
  // overwrite a good owner snapshot — snapshot readers reject empty boards.
  if (dashboard.leagues.length > 0) {
    await writeGlobalDashboardSnapshot(dashboard);
  }
  return json({
    ok: true,
    job: "rebuild-dashboard",
    status: dashboard.status,
    season: dashboard.season,
    week: dashboard.week,
    leagues: dashboard.leagues.length,
    asOf: dashboard.asOf,
    // The workflow log is the first place a "partial" status gets looked at;
    // carry the source errors so a failing league/source is named there.
    errors: dashboard.sourceErrors,
  });
}

/** How long the FantasyCalc job waits on the rate-limit prune after its refresh. */
const RATE_LIMIT_PRUNE_WAIT_MS = 5_000;

async function handleRefreshFantasyCalc(): Promise<Response> {
  // Daily piggyback: prune expired chat rate-limit buckets so the shared
  // quota table doesn't grow unbounded (audit finding #9). Best-effort and
  // run alongside the refresh, so neither a failed or stalled prune nor a
  // failed refresh holds up or skips the other.
  const prune = pruneRateLimitBuckets().catch((err: unknown) => {
    console.error("[cron] rate-limit bucket prune failed", err instanceof Error ? err.message : err);
    return 0;
  });
  let rateLimitBucketsPruned = 0;
  let result: Awaited<ReturnType<typeof refreshFantasyCalcCache>>;
  try {
    result = await refreshFantasyCalcCache();
  } finally {
    rateLimitBucketsPruned = await withDeadline(prune, RATE_LIMIT_PRUNE_WAIT_MS).catch(() => 0);
  }
  return json({ ok: true, job: "refresh-fantasycalc", rateLimitBucketsPruned, ...result });
}

async function handleReadDashboardSnapshot(): Promise<Response> {
  const dashboard = await readGlobalDashboardSnapshot();
  if (!dashboard) return json({ ok: false, error: "No stored dashboard snapshot." }, 404);
  return json({ ok: true, dashboard });
}

async function handleRefreshTeamSituational(): Promise<Response> {
  const result = await refreshTeamSituationalSnapshot();
  return json({ job: "refresh-team-situational", ...result });
}

async function handleRefreshChartExtras(): Promise<Response> {
  const result = await refreshChartExtrasSnapshot();
  return json({ job: "refresh-chart-extras", ...result });
}

async function handleRefreshPlayerInsights(): Promise<Response> {
  const result = await refreshPlayerInsightsSnapshot();
  return json({ job: "refresh-player-insights", ...result }, result.ok ? 200 : 502);
}

async function handleRefreshNflPlayers(): Promise<Response> {
  const result = await refreshNflPlayersCache();
  return json({ job: "refresh-nfl-players", ...result });
}

function parseNonNegativeInt(raw: string | null, fallback: number): number {
  if (raw == null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return fallback;
  return Math.floor(parsed);
}

async function handleBackfillValueHistory(url: URL): Promise<Response> {
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const limit = parseNonNegativeInt(
    url.searchParams.get("limit"),
    VALUE_HISTORY_BACKFILL_DEFAULT_LIMIT,
  );
  const result = await backfillValueHistoryBatch({ offset, limit });
  return json({ ok: true, ...result });
}

async function handleBackfillPickValueHistory(url: URL): Promise<Response> {
  const offset = parseNonNegativeInt(url.searchParams.get("offset"), 0);
  const limit = parseNonNegativeInt(
    url.searchParams.get("limit"),
    VALUE_HISTORY_BACKFILL_DEFAULT_LIMIT,
  );
  const result = await backfillPickValueHistoryBatch({ offset, limit });
  return json({ ok: true, ...result });
}

async function handleFinalizeAccuracy(url: URL): Promise<Response> {
  const seasonRaw = url.searchParams.get("season");
  const weekRaw = url.searchParams.get("week");
  const season = seasonRaw ? parseNonNegativeInt(seasonRaw, NaN) : undefined;
  const week = weekRaw ? parseNonNegativeInt(weekRaw, NaN) : undefined;
  // backfill=1 catches up every finished week (grades missing actuals, fills First Down); repeat until done.
  if (url.searchParams.get("backfill") === "1") {
    return json(await backfillProjectionAccuracy({ season: Number.isFinite(season) ? season : undefined, reset: url.searchParams.get("reset") === "1" }));
  }
  const result = await finalizeProjectionAccuracy({
    season: Number.isFinite(season) ? season : undefined,
    week: Number.isFinite(week) ? week : undefined,
  });
  return json(result);
}

async function handleSnapshotSleeperTrending(): Promise<Response> {
  const result = await snapshotSleeperTrendingWeekly();
  return json({ job: "snapshot-sleeper-trending", ...result });
}

async function handleScoringDecisionSnapshot(): Promise<Response> {
  const result = await runScoringDecisionSnapshot();
  return json({ job: "scoring-decision-snapshot", ...result });
}

async function handleScoringWeightsRefit(): Promise<Response> {
  const result = await runScoringWeightsRefit();
  return json({ job: "scoring-weights-refit", ...result });
}

async function handleXProducerPriority(url: URL): Promise<Response> {
  const fresh = url.searchParams.get("fresh") === "1";
  const result = await loadXProducerPrioritySet({ freshLeagues: fresh });
  return json({
    ok: true,
    job: "x-producer-priority",
    count: result.playerIds.length,
    ...result,
    contract: {
      ingest: "POST /api/ingest/player-news-x",
      preferPlayerId: true,
      unresolvedSamples: "ingest response includes unresolvedSamples (up to 10)",
      weekdayVolumeFloorHint: "alert if weekday X rows collapse (e.g. < 20)",
    },
  });
}

async function handleRefreshArticleFeeds(): Promise<Response> {
  const result = await refreshArticleFeeds();
  return json(result);
}

export async function GET(req: Request): Promise<Response> {
  if (!hasCronSecret(req)) return forbidden("Invalid or missing cron secret.");
  const url = new URL(req.url, "https://localhost");
  const job = url.searchParams.get("job");
  try {
    if (job === "rebuild-dashboard") return await handleRebuildDashboard(url);
    if (job === "refresh-fantasycalc") return await handleRefreshFantasyCalc();
    if (job === "read-dashboard-snapshot") return await handleReadDashboardSnapshot();
    if (job === "refresh-team-situational") return await handleRefreshTeamSituational();
    if (job === "refresh-chart-extras") return await handleRefreshChartExtras();
    if (job === "refresh-player-insights") return await handleRefreshPlayerInsights();
    if (job === "refresh-nfl-players") return await handleRefreshNflPlayers();
    if (job === "backfill-value-history") return await handleBackfillValueHistory(url);
    if (job === "backfill-pick-value-history") return await handleBackfillPickValueHistory(url);
    if (job === "finalize-accuracy") return await handleFinalizeAccuracy(url);
    if (job === "snapshot-sleeper-trending") return await handleSnapshotSleeperTrending();
    if (job === "scoring-decision-snapshot") return await handleScoringDecisionSnapshot();
    if (job === "scoring-weights-refit") return await handleScoringWeightsRefit();
    if (job === "x-producer-priority") return await handleXProducerPriority(url);
    if (job === "refresh-article-feeds") return await handleRefreshArticleFeeds();
    return badRequest(
      "Unknown or missing `job` param. Expected rebuild-dashboard, refresh-fantasycalc, read-dashboard-snapshot, refresh-team-situational, refresh-chart-extras, refresh-player-insights, refresh-nfl-players, backfill-value-history, backfill-pick-value-history, finalize-accuracy, snapshot-sleeper-trending, scoring-decision-snapshot, scoring-weights-refit, x-producer-priority, or refresh-article-feeds.",
    );
  } catch (err) {
    await captureServerError(err, { route: "cron/jobs", job: job ?? "unknown" });
    return internalError(err);
  }
}

export async function POST(req: Request): Promise<Response> {
  void req;
  return methodNotAllowed(["GET"]);
}
