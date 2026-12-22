/**
 * Additional read-only chat tools: news, advanced, projections, value history,
 * lineup/waiver/trade suggestions, and draft info. Prefer dashboard + source_cache.
 */
import { positionsByNeed, startsForRoster, type SkillPosition } from "./trade-needs.js";
import { and, desc, eq, gte, inArray, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Dashboard } from "./dashboard-schemas.js";
import { db, schema } from "./db.js";
import {
  optimizeLineup,
  optimizeValueTradeRoster,
  eligibleForSlot,
} from "./lineup-optimizer.js";
import {
  moveVerdict,
  scoreStartSit,
  scoreTrade,
  type MoveVerdict,
} from "./move-scoring.js";
import { readChartExtrasSnapshot } from "./nflverse-chart-extras.js";
import {
  DYNASTY_NEWS_TAG,
  isSleeperTimestampOnlyNews,
  newsPostDedupeKey,
} from "./player-news-filters.js";
import {
  PLAYER_NEWS_NOTES_SNAPSHOT_KEY,
  parseNotesSnapshot,
  retentionCutoff,
} from "./player-news-shared.js";
import { VALUE_HISTORY_CHART_MIN_DATE } from "./player-value-history.js";
import { scoreWaiverSuggestions } from "./waiver-suggestions.js";
import { injuryExposureFacts, loadRosContext, regularSeasonEndWeek, rosLineupDelta } from "./ros.js";
import { loadPropLineWeek, type PropLineWeekPayload } from "./prop-line-week.js";
import {
  buildPropHistory,
  compareHitsDesc,
  indexPlayedWeeks,
  indexWeekStatsByPlayer,
  playedWeeksForPlayer,
  propPlayerMatchKey,
  propPlayerNamePositionKey,
  weekStatsForPlayer,
} from "./prop-line-reads.js";
import { loadTeamWeekStats } from "./pfn-tables.js";
import { buildVacatedUsage, type VacatedUsageCandidate } from "./vacated-usage.js";
import { projectedPlayerPoints } from "./projected-standings.js";
import { loadWeekProjections, type WeekProjections } from "./sleeper-week-projections.js";
import { DEFAULT_LAST_REGULAR_WEEK } from "./league-schedule.js";
import { decodeSourceCachePayload } from "./source-cache-payload.js";
import { PLAYER_NEWS_SNAPSHOT_KEY } from "./sleeper.js";
import {   chatRosBudgetAllows, chatRosYieldAtMs,
  defaultToolLeague,
  findLeague,
  gameLineForTeam,
  leagueAssets,
  leagueSeasonLongAssets,
  loadBoomBustSummary,
  loadTradeMarketContext,
  loadDashboard,
  moveFreshness,
  opponentDefenseSos,
  resolvePlayerIdentity,
  tradeLineupBeforeAfter,
  waiverAdjustments,
  type ChatToolContext,
  type OpenAiToolDefinition, } from "./chat-tools.js";
import { loadActiveScoringWeights } from "./scoring-jobs.js";

export const EXTENDED_CHAT_TOOL_DEFINITIONS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_player_news",
      description:
        "Recent player news, including team- and league-scoped reports that affect the players in scope (QB changes, line injuries, coaching). Scope: one player, my roster, my opponent, or the whole league. Newest first. The response's coverage field distinguishes an empty result (\"empty\": genuinely no news) from a failed load (\"degraded\": items may be missing — say coverage was partial, not that nothing happened). Dates: publishedAt is the source's own publication time and can be null; ingestedAt is when the item entered the store, not when the news happened — report null-publishedAt items as undated (or \"ingested <date>\"), never as if ingestedAt were the event date.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          scope: {
            type: "string",
            enum: ["player", "roster", "opponent", "league"],
            description: "Defaults to roster when leagueId is set; player when playerId/playerName is set",
          },
          playerId: { type: "string" },
          playerName: { type: "string" },
          limit: { type: "number", description: "Max items (default 15, max 30)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_player_advanced",
      description:
        "Advanced/usage stats and insights for a player (season/rolling analytics, depth, chart extras, Boom/Bust, SOS).",
      parameters: {
        type: "object",
        properties: {
          playerId: { type: "string" },
          playerName: { type: "string" },
          leagueId: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_projections",
      description:
        "This week's projection plus projected points for each remaining regular-season week and their total (Sleeper's per-week projections in this league's scoring, with byes and injury timelines), for a player or my roster, plus trade value, prop lines (each with the player's season hit record against that line, when graded) and recent projection accuracy when available.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          scope: { type: "string", enum: ["player", "roster"] },
          playerId: { type: "string" },
          playerName: { type: "string" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_prop_board",
      description:
        "This week's player prop lines across the whole board (not just my roster), ranked hit-first. Each line carries odds, book count, movement since open, and the player's season hit record against this week's line (prior played weeks graded against this line, over side). Use for board-wide prop questions like best overs this week or who keeps clearing their rushing line. Hit records are evidence from stored lines and stats, not a guarantee.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          position: { type: "string", description: "Optional position filter e.g. WR" },
          stat: { type: "string", description: "Optional prop market e.g. rec_yards, rush_yards, pass_tds" },
          limit: { type: "number", description: "Default 15, max 30" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_value_history",
      description:
        "Trade-value trend for a player from stored FantasyCalc snapshots (downsampled; does not backfill from FantasyCalc).",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string", description: "Used to pick the league format key when set" },
          playerId: { type: "string" },
          playerName: { type: "string" },
          formatKey: { type: "string", description: "Optional explicit format key" },
          maxPoints: { type: "number", description: "Max points returned (default 24, max 40)" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "suggest_lineup",
      description:
        "Optimal start/sit for my team this week. Returns deterministic move-scoring labels and win-the-slot chances — explain them, never change them. The result carries raw per-player evidence (usage trend, game line, prop lines) and no written reasons; compose the explanation yourself from the evidence.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "suggest_waivers",
      description:
        "Best available free agents in my league, plus the user's waiver status (FAAB budget remaining, waiver position). Returns deterministic move-scoring labels (Must add / Add / Watch / Pass) per window — explain them, never change them — plus a suggested FAAB bid range (or priority note) per player: a heuristic, say so. Pass is hidden from lists unless asked. The result carries raw per-player evidence (usage trend, game line, prop lines) and no written reasons; compose the explanation yourself from the evidence.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          limit: { type: "number", description: "Default 10, max 20" },
          position: { type: "string", description: "Optional position filter e.g. WR" },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "suggest_trades",
      description:
        "Trade ideas with deterministic move-scoring labels (Accept / Lean accept / Decline) and fair-trade z bands — explain them, never change them. The result carries the values behind each idea and no written reasons; compose the explanation yourself from the values and margins.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          limit: { type: "number", description: "Default 5, max 8" },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_draft_info",
      description: "Owned draft picks and draft-related market context for a league (dynasty-focused).",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
];

function requireLeague(dashboard: Dashboard, leagueId: string) {
  const league = findLeague(dashboard, leagueId);
  if (!league) return null;
  return league;
}

function resolveOptionalPlayerId(
  dashboard: Dashboard,
  args: { playerId?: string; playerName?: string },
): { playerId: string | null; error?: string } {
  const hasArg = Boolean(args.playerId?.trim() || args.playerName?.trim());
  if (!hasArg) return { playerId: null };
  const resolved = resolvePlayerIdentity(dashboard, args);
  if ("error" in resolved) return { playerId: null, error: resolved.error };
  return { playerId: resolved.playerId };
}

function scopePlayerIds(
  dashboard: Dashboard,
  league: Dashboard["leagues"][number],
  scope: "player" | "roster" | "opponent" | "league",
  playerId: string | null,
): string[] {
  if (scope === "player") return playerId ? [playerId] : [];
  if (scope === "roster") {
    return [...league.starters, ...league.bench].map((p) => p.playerId);
  }
  if (scope === "opponent") {
    return (league.opponentTeam?.starters ?? []).map((p) => p.playerId);
  }
  return [...new Set(league.rosteredPlayerIds)].slice(0, 80);
}

async function readSourceCacheValue(cacheKey: string): Promise<unknown | null> {
  const rows = await db
    .select({ payload: schema.sourceCache.payload })
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, cacheKey))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  try {
    return decodeSourceCachePayload(row.payload);
  } catch {
    return null;
  }
}

export async function toolGetPlayerNews(
  ctx: ChatToolContext,
  args: {
    leagueId?: string;
    scope?: "player" | "roster" | "opponent" | "league";
    playerId?: string;
    playerName?: string;
    limit?: number;
  },
) {
  const dashboard = await loadDashboard(ctx);
  const resolved = resolveOptionalPlayerId(dashboard, args);
  if (resolved.error) return { ok: false as const, error: resolved.error };
  const playerId = resolved.playerId;
  const league = args.leagueId
    ? requireLeague(dashboard, args.leagueId)
    : defaultToolLeague(dashboard, ctx);
  const scope =
    args.scope
    ?? (playerId ? "player" : "roster");
  if ((scope === "roster" || scope === "opponent" || scope === "league") && !league) {
    return { ok: false as const, error: "League not found for this user." };
  }
  if (scope === "player" && !playerId) {
    return { ok: false as const, error: "Provide playerId or playerName for player scope." };
  }

  const ids = league
    ? scopePlayerIds(dashboard, league, scope, playerId)
    : playerId
      ? [playerId]
      : [];
  if (ids.length === 0) return { ok: true as const, coverage: "empty" as const, items: [], note: "No players in scope." };

  const limit = Math.min(30, Math.max(1, Math.floor(args.limit ?? 15)));
  const cutoff = retentionCutoff();
  const isDynastyContext = Boolean(league?.seasonLongFormat.isDynasty);
  const pageSize = scope === "player"
    ? Math.max(limit * 2, 16)
    : Math.max(limit * 4, 32);
  // Bound scanned rows so roundup fan-out cannot exhaust the query budget.
  const maxScan = scope === "player"
    ? pageSize
    : Math.max(limit * 20, 100);
  // Team-/league-scoped rows (QB changes, line injuries, coaching) carry no
  // playerId — join them through the teams of the players in scope instead.
  const teamById = new Map(dashboard.rankings.map((row) => [row.playerId, row.team]));
  const scopeTeams = [...new Set(
    ids.map((id) => teamById.get(id)).filter((t): t is string => Boolean(t)),
  )];
  const newsWhere = and(
    or(
      and(
        inArray(schema.sharedPlayerNews.playerId, ids),
        eq(schema.sharedPlayerNews.scope, "player"),
      ),
      ...(scopeTeams.length
        ? [and(
            eq(schema.sharedPlayerNews.scope, "team"),
            inArray(schema.sharedPlayerNews.team, scopeTeams),
          )]
        : []),
      ...(scope === "roster" || scope === "league"
        ? [eq(schema.sharedPlayerNews.scope, "league")]
        : []),
    ),
    or(
      and(
        sql`${schema.sharedPlayerNews.publishedAt} is not null`,
        gte(schema.sharedPlayerNews.publishedAt, cutoff),
      ),
      and(
        sql`${schema.sharedPlayerNews.publishedAt} is null`,
        gte(schema.sharedPlayerNews.createdAt, cutoff),
      ),
    ),
    ...(isDynastyContext
      ? []
      : [sql`NOT (${DYNASTY_NEWS_TAG} = ANY(${schema.sharedPlayerNews.tags}))`]),
  );

  const seenPost = new Set<string>();
  const items = [];
  let scanned = 0;
  // degraded: the scan threw mid-load — items may be partial, and an empty
  // items list here means failure, not "no news".
  let coverage: "ok" | "empty" | "degraded" = "ok";
  try {
    while (items.length < limit && scanned < maxScan) {
      const page = await db
      .select({
        id: schema.sharedPlayerNews.id,
        playerId: schema.sharedPlayerNews.playerId,
        player: schema.sharedPlayerNews.player,
        team: schema.sharedPlayerNews.team,
        scope: schema.sharedPlayerNews.scope,
        change: schema.sharedPlayerNews.change,
        newsType: schema.sharedPlayerNews.newsType,
        roleContext: schema.sharedPlayerNews.roleContext,
        signal: schema.sharedPlayerNews.signal,
        tags: schema.sharedPlayerNews.tags,
        sourceLabel: schema.sharedPlayerNews.sourceLabel,
        sourceUrl: schema.sharedPlayerNews.sourceUrl,
        externalId: schema.sharedPlayerNews.externalId,
        publishedAt: schema.sharedPlayerNews.publishedAt,
        createdAt: schema.sharedPlayerNews.createdAt,
        source: schema.sharedPlayerNews.source,
      })
      .from(schema.sharedPlayerNews)
      .where(newsWhere)
      // Roundup rows share timestamps. Keep offset page boundaries deterministic.
      .orderBy(
        desc(sql`coalesce(${schema.sharedPlayerNews.publishedAt}, ${schema.sharedPlayerNews.createdAt})`),
        desc(schema.sharedPlayerNews.id),
      )
      .limit(Math.min(pageSize, maxScan - scanned))
      .offset(scanned);

      if (page.length === 0) break;
      scanned += page.length;

      for (const row of page) {
        if (isSleeperTimestampOnlyNews(row)) continue;
        // Player-scoped reads keep every row for that player; global scopes
        // collapse a multi-player X roundup to one chat item.
        if (scope !== "player") {
          const postKey = newsPostDedupeKey(row);
          if (seenPost.has(postKey)) continue;
          seenPost.add(postKey);
        }
        items.push({
          playerId: row.playerId,
          player: row.player,
          team: row.team,
          scope: row.scope,
          change: row.change,
          newsType: row.newsType,
          roleContext: row.roleContext,
          signal: row.signal,
          tags: row.tags ?? [],
          sourceLabel: row.sourceLabel,
          sourceUrl: row.sourceUrl,
          // publishedAt is the source's publication time (null for undated
          // sources); ingestedAt is when the row was stored — label undated
          // items instead of presenting ingestion time as the news date.
          publishedAt: row.publishedAt?.toISOString() ?? null,
          ingestedAt: row.createdAt.toISOString(),
          source: row.source,
        });
        if (items.length >= limit) break;
      }
      if (page.length < pageSize) break;
    }
  } catch (err) {
    coverage = "degraded";
    console.error(
      "[chat] player news load failed",
      err instanceof Error ? err.message : String(err),
    );
  }
  if (coverage === "ok" && items.length === 0) coverage = "empty";

  const injuryRaw = await readSourceCacheValue(PLAYER_NEWS_SNAPSHOT_KEY);
  const notesPayloadRows = await db
    .select({ payload: schema.sourceCache.payload })
    .from(schema.sourceCache)
    .where(eq(schema.sourceCache.cacheKey, PLAYER_NEWS_NOTES_SNAPSHOT_KEY))
    .limit(1);
  const notes = parseNotesSnapshot(notesPayloadRows[0]?.payload);
  const injuryByPlayer: Record<string, unknown> = {};
  if (injuryRaw && typeof injuryRaw === "object" && !Array.isArray(injuryRaw)) {
    const map = injuryRaw as Record<string, unknown>;
    for (const id of ids.slice(0, 40)) {
      if (id in map) injuryByPlayer[id] = map[id];
    }
  }
  const notesByPlayer: Record<string, unknown> = {};
  for (const id of ids.slice(0, 40)) {
    if (notes[id]) notesByPlayer[id] = notes[id];
  }

  // Lightweight legacy player_news_items sample for the same ids (newest runs).
  let legacyItems: Array<{ playerId: string; change: string; sourceLabel: string; publishedAt: string }> = [];
  try {
    const legacy = await db
      .select({
        playerId: schema.playerNewsItems.playerId,
        change: schema.playerNewsItems.change,
        sourceLabel: schema.playerNewsItems.sourceLabel,
        publishedAt: schema.playerNewsItems.sourcePublishedAt,
      })
      .from(schema.playerNewsItems)
      // Same retention window as the items above; the cutoff also drops undated rows.
      .where(and(
        inArray(schema.playerNewsItems.playerId, ids.slice(0, 40)),
        gte(schema.playerNewsItems.sourcePublishedAt, cutoff),
      ))
      .orderBy(sql`${schema.playerNewsItems.sourcePublishedAt} desc nulls last`)
      .limit(Math.min(10, limit));
    legacyItems = legacy.flatMap((row) => row.publishedAt
      ? [{
        playerId: row.playerId,
        change: row.change,
        sourceLabel: row.sourceLabel,
        publishedAt: row.publishedAt.toISOString(),
      }]
      : []);
  } catch {
    legacyItems = [];
  }

  return {
    ok: true as const,
    scope,
    leagueId: league?.id ?? null,
    coverage,
    items,
    legacyItems,
    injurySnapshot: injuryByPlayer,
    notesSnapshot: notesByPlayer,
  };
}

export async function toolGetPlayerAdvanced(
  ctx: ChatToolContext,
  args: { playerId?: string; playerName?: string; leagueId?: string },
) {
  const dashboard = await loadDashboard(ctx);
  const resolved = resolvePlayerIdentity(dashboard, args);
  if ("error" in resolved) return { ok: false as const, error: resolved.error };
  const playerId = resolved.playerId;

  const league =
    (args.leagueId ? requireLeague(dashboard, args.leagueId) : null)
    ?? defaultToolLeague(dashboard, ctx, { preferRosterOf: playerId });

  // Analytics entity ids are `POS:<gsis>`; Sleeper rosters resolve to playerId.
  const entity =
    dashboard.analytics.entities.find((row) => row.playerId === playerId)
    ?? dashboard.analytics.entities.find((row) => row.id === playerId)
    ?? null;
  const insights = dashboard.playerInsights;
  const depth = insights.depth[playerId] ?? null;
  const depthPrevious = insights.depthPrevious[playerId] ?? null;
  const sos = league
    ? dashboard.strengthOfSchedule.find((row) => row.leagueId === league.id) ?? null
    : null;
  const weekly = dashboard.rankings.find((row) => row.playerId === playerId) ?? null;
  const team = weekly?.team ?? entity?.team ?? null;
  const position = (weekly?.position ?? entity?.position ?? null) as
    | "QB"
    | "RB"
    | "WR"
    | "TE"
    | "K"
    | null;

  let chartExtras: { player?: unknown; team?: unknown; recentSnaps?: unknown } = {};
  try {
    const extras = await readChartExtrasSnapshot();
    if (extras) {
      // Chart extras are keyed by nflverse play-by-play ids, which the
      // analytics entity carries as `POS:<gsis>` — the Sleeper id never joins.
      const gsisId = entity?.id.includes(":") ? entity.id.split(":")[1] : null;
      const snapName = entity?.name ?? weekly?.name ?? null;
      chartExtras = {
        player: (gsisId ? extras.players[gsisId] : undefined) ?? null,
        team: team ? extras.teams[team] ?? null : null,
        // Name match only — a team/position fallback would return a
        // teammate's snaps as this player's.
        recentSnaps: snapName == null ? [] : extras.snaps
          .filter((row) => row.player === snapName)
          .slice(-6),
      };
    }
  } catch {
    chartExtras = {};
  }

  const boomBust =
    league && position && (position === "QB" || position === "RB" || position === "WR" || position === "TE")
      ? await loadBoomBustSummary({
        leagueId: league.id,
        playerId,
        position,
        scoringSettings: league.scoringSettings,
      })
      : { status: "unavailable" as const, reason: "Boom/Bust needs a skill position and league context." };

  const sosForTeam = team && sos && position && (position === "QB" || position === "RB" || position === "WR" || position === "TE")
    ? sos.table[team]?.[position] ?? null
    : null;

  return {
    ok: true as const,
    playerId,
    name: entity?.name ?? weekly?.name ?? args.playerName ?? playerId,
    team,
    position,
    analytics: entity
      ? {
        seasonGames: entity.seasonGames,
        rollingGames: entity.rollingGames,
        season: entity.season,
        rolling17: entity.rolling17,
        weeklyExpected: entity.weeklyExpected.slice(-5),
        weeklySnaps: entity.weeklySnaps.slice(-5),
      }
      : null,
    depth,
    depthPrevious,
    chartExtras,
    strengthOfSchedule: sosForTeam,
    boomBust,
    analyticsAsOf: dashboard.analytics.asOf,
    throughWeek: dashboard.analytics.throughWeek,
  };
}

/**
 * Each player's projected points for remaining regular-season weeks, plus a
 * separate playoff block when the league configures playoffs: this week from
 * the app's projection, later weeks from Sleeper's per-week projections scored
 * in the league's rules (which already reflect byes and injury timelines; no
 * row means bye or out that week). Weeks Sleeper cannot supply are listed on
 * each block.
 */
export async function loadUpcomingOutlook(
  season: number,
  currentWeek: number,
  league: Dashboard["leagues"][number],
  players: ReadonlyArray<{ playerId: string; position: string | null; thisWeek: number | null }>,
  loadProjections: (season: number, week: number) => Promise<WeekProjections> = loadWeekProjections,
) {
  const lastWeek = league.playoffs?.weekStart ? league.playoffs.weekStart - 1 : DEFAULT_LAST_REGULAR_WEEK;
  const later = Array.from({ length: Math.max(0, lastWeek - currentWeek) }, (_, i) => currentWeek + 1 + i);
  // Fantasy playoffs run past the regular-season window; Sleeper crowns a
  // champion by NFL week 17. Kept as a separate block so a "remaining
  // schedule" total never blends postseason into regular weeks.
  const PLAYOFF_LAST_WEEK = 17;
  const playoffFirst = league.playoffs?.weekStart ?? null;
  const playoffWeeks = playoffFirst != null && playoffFirst <= PLAYOFF_LAST_WEEK
    ? Array.from(
      { length: Math.max(0, PLAYOFF_LAST_WEEK - Math.max(playoffFirst, currentWeek) + 1) },
      (_, i) => Math.max(playoffFirst, currentWeek) + i,
    )
    : [];
  const laterPlayoff = playoffWeeks.filter((week) => week !== currentWeek);
  const loaded = await Promise.allSettled(
    [...later, ...laterPlayoff].map((week) => loadProjections(season, week)),
  );
  const weeks = new Map<number, WeekProjections>();
  const missingWeeks: number[] = [];
  const missingPlayoffWeeks: number[] = [];
  loaded.forEach((result, i) => {
    const week = i < later.length ? later[i]! : laterPlayoff[i - later.length]!;
    if (result.status === "fulfilled") weeks.set(week, result.value);
    else if (i < later.length) missingWeeks.push(week);
    else missingPlayoffWeeks.push(week);
  });
  const round1 = (value: number) => Math.round(value * 10) / 10;
  const rowsFor = (
    player: { playerId: string; position: string | null; thisWeek: number | null },
    range: readonly number[],
  ) => {
    const rows: Array<{ week: number; projected: number | null; opponent: string | null; source: "app" | "sleeper" }> = [];
    for (const week of range) {
      if (week === currentWeek) {
        rows.push({ week, projected: player.thisWeek == null ? null : round1(player.thisWeek), opponent: null, source: "app" });
        continue;
      }
      if (!weeks.has(week)) continue;
      const entry = weeks.get(week)?.players.get(player.playerId);
      rows.push({
        week,
        projected: round1(projectedPlayerPoints({ position: player.position ?? "" }, entry, league)),
        opponent: entry?.opponent ?? null,
        source: "sleeper",
      });
    }
    const total = rows.reduce((sum, row) => sum + (row.projected ?? 0), 0);
    return { weeks: rows, total: round1(total) };
  };
  return {
    firstWeek: currentWeek <= lastWeek ? currentWeek : null,
    lastWeek,
    missingWeeks,
    byPlayer: new Map(players.map((player) => [
      player.playerId,
      rowsFor(player, [currentWeek, ...later].filter((week) => week <= lastWeek)),
    ] as const)),
    playoffs: playoffWeeks.length > 0
      ? {
        firstWeek: playoffWeeks[0]!,
        lastWeek: playoffWeeks[playoffWeeks.length - 1]!,
        missingWeeks: missingPlayoffWeeks,
        byPlayer: new Map(players.map((player) => [player.playerId, rowsFor(player, playoffWeeks)] as const)),
      }
      : null,
  };
}

/** Season hit record for one prop line: prior played weeks graded against it. */
export type PropLineHitRecord = {
  games: number;
  overs: number;
  unders: number;
  pushes: number;
  /** overs / (overs + unders); null when no decided games. */
  hitRate: number | null;
};

type PropLine = PropLineWeekPayload["lines"][number];

const round1dp = (value: number) => Math.round(value * 10) / 10;

/**
 * Raw per-player evidence for the move tools (suggest_lineup, suggest_waivers):
 * last-3-games usage from the nflverse week stats and snaps, this week's NFL
 * game line, and the player's stored prop lines. Numbers only, no prose and
 * no scoring internals, so the model composes its own reasoning from it.
 * Every source is cached and independently optional; a failed load degrades
 * that block to null instead of failing the tool.
 */
export type MovePlayerEvidence = {
  usage: {
    games: number;
    snapSharePct: number | null;
    targetSharePct: number | null;
    targetsPerGame: number;
    carriesPerGame: number;
    pprPointsPerGame: number;
  } | null;
  /** Season-to-date rates over every covered played week; pairs with `usage`
   * (the last-3 window) so the model can tell a changed role from a hot week. */
  season: {
    games: number;
    snapSharePct: number | null;
    targetSharePct: number | null;
    targetsPerGame: number;
    carriesPerGame: number;
    pprPointsPerGame: number;
  } | null;
  game: ReturnType<typeof gameLineForTeam>;
  propLines: Array<{
    stat: string;
    line: number;
    overOdds: number | null;
    underOdds: number | null;
    bookCount: number;
    openLine: number | null;
    move: number | null;
    firstObservedAt: string;
    latestPulledAt: string;
    pullCount: number;
    market: PropLineWeekPayload["lines"][number]["market"];
  }>;
  /** A player-scoped news item in the last 7 days reported an injury, role,
   * depth-chart, or workload change — the data the S1/S2 rules reason over.
   * "unavailable" when the news load failed, so a failed read is never
   * mistaken for "no role change reported". */
  roleChange: "reported" | "none" | "unavailable";
};

type MoveEvidenceIndex = {
  forPlayer: (player: {
    playerId: string;
    name: string;
    team: string | null;
    position: string;
  }) => MovePlayerEvidence;
};

export async function loadMoveEvidenceIndex(dashboard: Dashboard): Promise<MoveEvidenceIndex> {
  const { season, week } = dashboard;
  let usageFor: ((player: { playerId: string; name: string; team: string | null; position: string }) => { usage: MovePlayerEvidence["usage"]; season: MovePlayerEvidence["season"] } | null) | null = null;
  if (week > 1) {
    try {
      const { stats, snaps } = await loadTeamWeekStats(season);
      const prior = stats.filter((row) => row.week >= 1 && row.week <= week - 1);
      // Stat rows carry nflverse (GSIS) ids while tool players carry Sleeper
      // ids, so resolve through the prop-line-reads identity index (id, then
      // unambiguous name+position, then name+team+position), never by raw id.
      const statsIndex = indexWeekStatsByPlayer(prior);
      const statWeeks = new Set(prior.map((row) => row.week));
      const playedIndex = indexPlayedWeeks(snaps.filter((snap) => snap.week <= week - 1));
      type SnapRow = (typeof snaps)[number];
      const snapsByTeamKey = new Map<string, Map<number, SnapRow>>();
      const snapsByCrossKey = new Map<string, Map<number, SnapRow>>();
      const crossTeamsByWeek = new Map<string, Map<number, Set<string>>>();
      for (const row of snaps) {
        if (row.week > week - 1 || row.offenseSnaps <= 0) continue;
        const teamKey = propPlayerMatchKey(row.name, row.team, row.position);
        const teamMap = snapsByTeamKey.get(teamKey) ?? new Map<number, SnapRow>();
        teamMap.set(row.week, row);
        snapsByTeamKey.set(teamKey, teamMap);
        const crossKey = propPlayerNamePositionKey(row.name, row.position);
        const crossMap = snapsByCrossKey.get(crossKey) ?? new Map<number, SnapRow>();
        crossMap.set(row.week, row);
        snapsByCrossKey.set(crossKey, crossMap);
        const weeks = crossTeamsByWeek.get(crossKey) ?? new Map<number, Set<string>>();
        const teams = weeks.get(row.week) ?? new Set<string>();
        teams.add(row.team);
        weeks.set(row.week, teams);
        crossTeamsByWeek.set(crossKey, weeks);
      }
      // Same resolution order as playedWeeksForPlayer: name+position first
      // (skipped when that identity is ambiguous), then name+team+position.
      const snapMapFor = (player: { name: string; team: string | null; position: string }) => {
        const crossKey = propPlayerNamePositionKey(player.name, player.position);
        const ambiguous = [...(crossTeamsByWeek.get(crossKey)?.values() ?? [])].some((teams) => teams.size > 1);
        if (!ambiguous) {
          const cross = snapsByCrossKey.get(crossKey);
          if (cross?.size) return cross;
        }
        return snapsByTeamKey.get(propPlayerMatchKey(player.name, player.team, player.position)) ?? null;
      };
      usageFor = (player) => {
        const statRows = weekStatsForPlayer(statsIndex, player);
        const statByWeek = new Map(statRows.map((row) => [row.week, row]));
        const played = playedWeeksForPlayer(playedIndex, player);
        // The window is the player's last three PLAYED weeks (from snaps), so
        // a played week with no stat row counts as a zero week rather than
        // being skipped for an older productive game; the snap and stat
        // averages describe the same weeks. Played weeks are first filtered
        // to the stats dataset's covered weeks (the buildPropHistory rule):
        // snaps can publish ahead of stats, and a stats load that came back
        // empty must read as unavailable evidence, not zero production.
        // Without snap data at all, fall back to the last three stat weeks.
        const coveredPlayed = new Set([...played].filter((w) => statWeeks.has(w)));
        const seasonWeeks = (played.size > 0 ? [...coveredPlayed] : statRows.map((row) => row.week))
          .sort((a, b) => b - a);
        if (seasonWeeks.length === 0) return null;
        const snapByWeek = snapMapFor(player);
        const avg = (values: number[]) => round1dp(values.reduce((sum, v) => sum + v, 0) / values.length);
        const summarize = (weeks: number[]) => {
          const shares = weeks
            .map((w) => statByWeek.get(w)?.targetShare ?? (coveredPlayed.has(w) ? 0 : null))
            .filter((v): v is number => v !== null);
          return {
            games: weeks.length,
            snapSharePct: snapByWeek ? avg(weeks.map((w) => snapByWeek.get(w)?.offensePct ?? 0)) : null,
            targetSharePct: shares.length ? avg(shares) : null,
            targetsPerGame: avg(weeks.map((w) => statByWeek.get(w)?.targets ?? 0)),
            carriesPerGame: avg(weeks.map((w) => statByWeek.get(w)?.carries ?? 0)),
            pprPointsPerGame: avg(weeks.map((w) => statByWeek.get(w)?.fantasyPpr ?? 0)),
          };
        };
        return {
          usage: summarize(seasonWeeks.slice(0, 3)),
          season: summarize(seasonWeeks),
        };
      };
    } catch (err) {
      console.error(
        "[chat] move evidence usage load failed",
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  // Role-change flag: player-scoped news in the last 7 days whose signal or
  // role context reports an injury/role/depth/workload change. One bounded
  // query over the dashboard's player ids; degrades to "none reported".
  const roleChangeIds = new Set<string>();
  let roleChangeFailed = false;
  try {
    const ROLE_CHANGE_PATTERN = /injur|role|depth|starter|promot|demot|snap|workload|suspen|practice|\bdnp\b/i;
    const ids = [
      ...new Set([
        ...dashboard.leagues.flatMap((item) => [
          ...item.starters.map((p) => p.playerId),
          ...item.bench.map((p) => p.playerId),
          ...item.rosteredPlayerIds,
        ]),
        ...dashboard.rankings.map((row) => row.playerId),
      ]),
    ].slice(0, 800);
    const newsCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    for (let offset = 0; offset < ids.length; offset += 200) {
      const rows = await db
        .select({
          playerId: schema.sharedPlayerNews.playerId,
          signal: schema.sharedPlayerNews.signal,
          roleContext: schema.sharedPlayerNews.roleContext,
        })
        .from(schema.sharedPlayerNews)
        .where(and(
          inArray(schema.sharedPlayerNews.playerId, ids.slice(offset, offset + 200)),
          eq(schema.sharedPlayerNews.scope, "player"),
          sql`coalesce(${schema.sharedPlayerNews.publishedAt}, ${schema.sharedPlayerNews.createdAt}) >= ${newsCutoff}`,
        ))
        .limit(2_000);
      for (const row of rows) {
        if (row.playerId && (ROLE_CHANGE_PATTERN.test(row.signal ?? "") || ROLE_CHANGE_PATTERN.test(row.roleContext))) {
          roleChangeIds.add(row.playerId);
        }
      }
    }
  } catch (err) {
    roleChangeFailed = true;
    console.error(
      "[chat] move evidence role-change load failed",
      err instanceof Error ? err.message : String(err),
    );
  }

  const propLinesByPlayer = new Map<string, MovePlayerEvidence["propLines"]>();
  try {
    const propWeek = await loadPropLineWeek({ season, week });
    for (const line of propWeek?.lines ?? []) {
      const rows = propLinesByPlayer.get(line.playerId) ?? [];
      if (rows.length < 3) {
        rows.push({
          stat: line.stat,
          line: line.line,
          overOdds: line.overOdds,
          underOdds: line.underOdds,
          bookCount: line.bookCount,
          openLine: line.openLine,
          move: line.move,
          firstObservedAt: line.firstObservedAt,
          latestPulledAt: line.latestPulledAt,
          pullCount: line.pullCount,
          market: line.market,
        });
      }
      propLinesByPlayer.set(line.playerId, rows);
    }
  } catch (err) {
    console.error(
      "[chat] move evidence prop lines load failed",
      err instanceof Error ? err.message : String(err),
    );
  }

  return {
    forPlayer: (player) => {
      const rates = usageFor ? usageFor(player) : null;
      return {
        usage: rates?.usage ?? null,
        season: rates?.season ?? null,
        game: gameLineForTeam(dashboard, player.team),
        propLines: propLinesByPlayer.get(player.playerId) ?? [],
        roleChange: roleChangeFailed
          ? "unavailable"
          : roleChangeIds.has(player.playerId)
            ? "reported"
            : "none",
      };
    },
  };
}

type PropHitIndex = {
  historyFor: (line: PropLine) => PropLineHitRecord | null;
  /** Last week the stats payload actually covers; can trail the slate week. */
  throughWeek: number;
};

/**
 * Index of season hit records for prop lines, built exactly like the Game
 * Lines board: nflverse week stats and snap counts through the week before
 * the slate week, graded by buildPropHistory against this week's line.
 * index is null when history cannot be built (week 1 or no stats yet);
 * degraded marks a failed load, which callers surface instead of letting
 * every line silently show no history.
 */
async function loadPropHitIndex(
  season: number,
  week: number,
): Promise<{ index: PropHitIndex | null; degraded: boolean }> {
  if (week <= 1) return { index: null, degraded: false };
  try {
    const { stats, snaps } = await loadTeamWeekStats(season);
    const priorStats = stats.filter((row) => row.week >= 1 && row.week <= week - 1);
    if (priorStats.length === 0) return { index: null, degraded: false };
    const statsByPlayer = indexWeekStatsByPlayer(priorStats);
    const playedByPlayer = indexPlayedWeeks(snaps.filter((snap) => snap.week <= week - 1));
    const statWeeks = new Set(priorStats.map((row) => row.week));
    const throughWeek = Math.max(...statWeeks);
    return {
      degraded: false,
      index: {
        throughWeek,
        historyFor: (line) => {
          if (!line.position) return null;
          const ref = { playerId: line.playerId, name: line.name, team: line.team, position: line.position };
          const history = buildPropHistory(
            line.stat,
            line.line,
            weekStatsForPlayer(statsByPlayer, ref),
            playedWeeksForPlayer(playedByPlayer, ref),
            statWeeks,
          );
          if (history.games === 0) return null;
          return {
            games: history.games,
            overs: history.overs,
            unders: history.unders,
            pushes: history.pushes,
            hitRate: history.hitRate,
          };
        },
      },
    };
  } catch (err) {
    console.error(
      "[chat] prop hit index load failed",
      err instanceof Error ? err.message : String(err),
    );
    return { index: null, degraded: true };
  }
}

export async function toolGetProjections(
  ctx: ChatToolContext,
  args: {
    leagueId?: string;
    scope?: "player" | "roster";
    playerId?: string;
    playerName?: string;
  },
) {
  const dashboard = await loadDashboard(ctx);
  const league = args.leagueId
    ? requireLeague(dashboard, args.leagueId)
    : defaultToolLeague(dashboard, ctx);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  const scope = args.scope ?? (args.playerId || args.playerName ? "player" : "roster");
  const resolved = resolveOptionalPlayerId(dashboard, args);
  if (scope === "player" && resolved.error) {
    return { ok: false as const, error: resolved.error };
  }
  const playerId = resolved.playerId;
  const ids =
    scope === "player"
      ? (playerId ? [playerId] : [])
      : [...league.starters, ...league.bench].map((p) => p.playerId);
  if (ids.length === 0) {
    return { ok: false as const, error: scope === "player" ? "Provide playerId or playerName." : "Empty roster." };
  }

  const formatKey = league.seasonLongFormat.key;
  const assets = leagueAssets(dashboard, league.id);
  const valueById = new Map(assets.map((row) => [row.playerId, row]));

  const players = ids.map((id) => {
    const weekly =
      dashboard.rankings.find((row) => row.playerId === id && row.leagueId === league.id)
      ?? dashboard.rankings.find((row) => row.playerId === id)
      ?? null;
    const ros = valueById.get(id) ?? null;
    const roster = [...league.starters, ...league.bench].find((p) => p.playerId === id);
    const adviceFields = {
      projectionRange: weekly?.projectionRange ?? roster?.projectionRange ?? null,
      usageProjection: roster?.usageProjection ?? null,
      usageGames: roster?.usageGames ?? 0,
      gameTime: weekly?.gameTime ?? roster?.gameTime ?? null,
    };
    return {
      playerId: id,
      name: weekly?.name ?? ros?.name ?? roster?.name ?? id,
      position: weekly?.position ?? ros?.position ?? roster?.position ?? null,
      team: weekly?.team ?? ros?.team ?? roster?.team ?? null,
      week: weekly
        ? {
          leagueProjection: weekly.leagueProjection,
          vegasProjection: weekly.vegasProjection,
          sleeperProjection: weekly.sleeperProjection,
          projectionSource: weekly.projectionSource,
          opponent: weekly.opponent,
          isBye: weekly.isBye,
          ...adviceFields,
        }
        : {
          leagueProjection: roster?.projection ?? null,
          vegasProjection: null,
          sleeperProjection: null,
          projectionSource: roster?.projectionSource ?? null,
          opponent: roster?.opponent ?? null,
          isBye: roster?.isBye ?? false,
          ...adviceFields,
        },
      restOfSeason: ros
        ? { value: ros.value, overallRank: ros.overallRank, positionRank: ros.positionRank, trend30Day: ros.trend30Day }
        : null,
    };
  });

  const outlook = await loadUpcomingOutlook(
    dashboard.season,
    dashboard.week,
    league,
    players.map((player) => ({
      playerId: player.playerId,
      position: player.position,
      thisWeek: player.week.leagueProjection,
    })),
  );

  let propLines: unknown[] = [];
  try {
    const weekProps = await loadPropLineWeek({ season: dashboard.season, week: dashboard.week });
    const idSet = new Set(ids);
    const lines = weekProps.lines.filter((line) => idSet.has(line.playerId)).slice(0, 40);
    const hit = lines.length > 0 ? await loadPropHitIndex(dashboard.season, dashboard.week) : null;
    propLines = lines.map((line) => ({ ...line, history: hit?.index ? hit.index.historyFor(line) : null }));
  } catch {
    propLines = [];
  }

  let accuracy: unknown[] = [];
  try {
    accuracy = await db
      .select({
        playerId: schema.projectionAccuracy.playerId,
        week: schema.projectionAccuracy.week,
        vegasProjection: schema.projectionAccuracy.vegasProjection,
        firstDownProjection: schema.projectionAccuracy.firstDownProjection,
        actualScore: schema.projectionAccuracy.actualScore,
      })
      .from(schema.projectionAccuracy)
      .where(
        and(
          eq(schema.projectionAccuracy.leagueId, league.id),
          eq(schema.projectionAccuracy.season, dashboard.season),
          inArray(schema.projectionAccuracy.playerId, ids.slice(0, 30)),
        ),
      )
      .orderBy(desc(schema.projectionAccuracy.week))
      .limit(40);
  } catch {
    accuracy = [];
  }

  return {
    ok: true as const,
    season: dashboard.season,
    week: dashboard.week,
    leagueId: league.id,
    formatKey,
    scope,
    players: players.map((player) => ({
      ...player,
      upcoming: outlook.byPlayer.get(player.playerId) ?? null,
      upcomingPlayoffs: outlook.playoffs?.byPlayer.get(player.playerId) ?? null,
    })),
    upcomingNote: `upcoming: projected points per remaining regular-season week (through week ${outlook.lastWeek}) and their total.${outlook.playoffs ? ` upcomingPlayoffs: same, but only the fantasy playoff weeks ${outlook.playoffs.firstWeek}-${outlook.playoffs.lastWeek}.` : ""} This week is the app's projection; later weeks are Sleeper's per-week projections in this league's scoring, which already reflect byes and injury timelines (0 or a missing week means bye or out). Third-party projections, not a guarantee.${outlook.missingWeeks.length ? ` Week(s) ${outlook.missingWeeks.join(", ")} could not be loaded.` : ""}${outlook.playoffs?.missingWeeks.length ? ` Playoff week(s) ${outlook.playoffs.missingWeeks.join(", ")} could not be loaded.` : ""} restOfSeason is trade value, not points.`,
    propLines,
    projectionAccuracy: accuracy,
  };
}

/**
 * Board-wide prop scan: every stored line for the slate week (not just the
 * user's roster), each with its season hit record against this week's line,
 * ranked hit-first with the Game Lines board's own ordering (most clears,
 * then best hit rate; no graded history sorts last).
 */
export async function toolGetPropBoard(
  ctx: ChatToolContext,
  args: { leagueId?: string; position?: string; stat?: string; limit?: number },
) {
  const dashboard = await loadDashboard(ctx);
  const league = args.leagueId
    ? requireLeague(dashboard, args.leagueId)
    : defaultToolLeague(dashboard, ctx);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  let weekProps: PropLineWeekPayload;
  try {
    weekProps = await loadPropLineWeek({ season: dashboard.season, week: dashboard.week });
  } catch {
    return { ok: false as const, error: "Prop lines could not be loaded." };
  }

  const position = args.position?.trim().toUpperCase() || null;
  const stat = args.stat?.trim().toLowerCase() || null;
  const filtered = weekProps.lines.filter(
    (line) =>
      (!position || line.position?.toUpperCase() === position) &&
      (!stat || line.stat.toLowerCase() === stat),
  );

  const hit = await loadPropHitIndex(dashboard.season, dashboard.week);
  const entries = filtered.map((line) => ({ ...line, history: hit.index ? hit.index.historyFor(line) : null }));
  entries.sort((left, right) =>
    compareHitsDesc(
      { hitRate: left.history?.hitRate ?? null, hits: left.history?.overs, name: left.name, stat: left.stat },
      { hitRate: right.history?.hitRate ?? null, hits: right.history?.overs, name: right.name, stat: right.stat },
    ),
  );
  const limit = Math.min(Math.max(args.limit ?? 15, 1), 30);

  return {
    ok: true as const,
    season: dashboard.season,
    week: dashboard.week,
    leagueId: league.id,
    pulledAt: weekProps.pulledAt,
    ...(weekProps.degraded ? { degraded: true as const } : {}),
    totalLines: filtered.length,
    historyThroughWeek: hit.index?.throughWeek ?? null,
    ...(hit.degraded ? { historyDegraded: true as const } : {}),
    note:
      "history grades this season's prior played weeks against THIS week's line, over side; pushes are excluded from hitRate and a null history means no graded weeks (unsupported market, no stats coverage, or the player has not played). historyThroughWeek is the last week the stats actually cover and can trail the slate week; historyDegraded means the stats load failed, so no records could be built. Lines are the stored consensus snapshot (line, odds, bookCount, move since open), not live odds. The market block is computed from consensus median prices across books that may quote nearby thresholds, so its probabilities are approximate estimates for the consensus line, not a single book's quote at that threshold. A hit record is evidence, not a guarantee.",
    board: entries.slice(0, limit),
  };
}

function downsamplePoints<T>(points: T[], maxPoints: number): T[] {
  if (points.length <= maxPoints) return points;
  const out: T[] = [];
  const last = points.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const index = i === maxPoints - 1 ? last : Math.round((i * last) / (maxPoints - 1));
    const point = points[index];
    if (point !== undefined) out.push(point);
  }
  return out;
}

export async function toolGetValueHistory(
  ctx: ChatToolContext,
  args: {
    leagueId?: string;
    playerId?: string;
    playerName?: string;
    formatKey?: string;
    maxPoints?: number;
  },
) {
  const dashboard = await loadDashboard(ctx);
  const resolved = resolvePlayerIdentity(dashboard, args);
  if ("error" in resolved) return { ok: false as const, error: resolved.error };
  const playerId = resolved.playerId;

  const league = args.leagueId
    ? requireLeague(dashboard, args.leagueId)
    : defaultToolLeague(dashboard, ctx, { preferRosterOf: playerId });
  const formatKey = args.formatKey?.trim() || league?.seasonLongFormat.key;
  if (!formatKey) return { ok: false as const, error: "formatKey or leagueId required." };

  const maxPoints = Math.min(40, Math.max(4, Math.floor(args.maxPoints ?? 24)));
  const today = new Date().toISOString().slice(0, 10);
  const rows = await db
    .select({
      snapshotDate: schema.playerValueSnapshots.snapshotDate,
      playerName: schema.playerValueSnapshots.playerName,
      position: schema.playerValueSnapshots.position,
      value: schema.playerValueSnapshots.value,
    })
    .from(schema.playerValueSnapshots)
    .where(
      and(
        eq(schema.playerValueSnapshots.formatKey, formatKey),
        eq(schema.playerValueSnapshots.playerId, playerId),
        gte(schema.playerValueSnapshots.snapshotDate, VALUE_HISTORY_CHART_MIN_DATE),
        lte(schema.playerValueSnapshots.snapshotDate, today),
      ),
    )
    // Newest 400, returned oldest first: an ascending limit would drop the latest snapshots.
    .orderBy(desc(schema.playerValueSnapshots.snapshotDate))
    .limit(400);
  rows.reverse();

  if (rows.length === 0) {
    return {
      ok: true as const,
      playerId,
      formatKey,
      points: [],
      note: "No stored value snapshots for this player/format.",
    };
  }

  const latest = rows[rows.length - 1]!;
  const points = downsamplePoints(
    rows.map((row) => ({ date: row.snapshotDate, value: row.value })),
    maxPoints,
  );
  const first = points[0];
  const last = points[points.length - 1];
  return {
    ok: true as const,
    playerId,
    name: latest.playerName,
    position: latest.position,
    formatKey,
    points,
    change: first && last ? last.value - first.value : null,
  };
}

export async function toolSuggestLineup(ctx: ChatToolContext, args: { leagueId: string }) {
  const dashboard = await loadDashboard(ctx);
  const league = requireLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  const before = {
    starters: league.starters.map((p) => ({ ...p })),
    bench: league.bench.map((p) => ({ ...p })),
  };
  const optimized = optimizeLineup(before.starters, before.bench);
  const beforeIds = before.starters.map((p) => p.playerId);
  const afterIds = optimized.starters.map((p) => p.playerId);
  const sit = before.starters.filter((p) => !afterIds.includes(p.playerId) && p.playerId !== "0");
  const start = optimized.starters.filter((p) => !beforeIds.includes(p.playerId) && p.playerId !== "0");

  const beforeProj = before.starters.reduce((sum, p) => sum + (p.projection ?? 0), 0);
  const afterProj = optimized.starters.reduce((sum, p) => sum + (p.projection ?? 0), 0);

  const rankingById = new Map(
    dashboard.rankings
      .filter((row) => row.leagueId === league.id)
      .map((row) => [row.playerId, row]),
  );

  const weights = await loadActiveScoringWeights();
  // Teammates Out or Doubtful vacate their season usage for the rest of the
  // NFL team (SCORING_SPEC). The injured pool is the league's roster plus
  // ranking rows — an out teammate missing from both contributes nothing.
  let vacatedById: Map<string, { vacatedTargetSharePts: number; vacatedCarriesPerGame: number }> = new Map();
  if (dashboard.week > 1) {
    try {
      const { stats } = await loadTeamWeekStats(dashboard.season);
      const vacatedCandidates = new Map<string, VacatedUsageCandidate>();
      for (const player of [...league.starters, ...league.bench, ...rankingById.values()]) {
        if (player.playerId && !vacatedCandidates.has(player.playerId)) {
          vacatedCandidates.set(player.playerId, {
            playerId: player.playerId,
            name: player.name,
            team: player.team,
            position: player.position,
            injuryStatus: player.injuryStatus,
          });
        }
      }
      vacatedById = buildVacatedUsage(
        [...vacatedCandidates.values()],
        stats.filter((row) => row.week >= 1 && row.week <= dashboard.week - 1),
      );
    } catch (error) {
      console.error("[chat] vacated-usage load failed", error instanceof Error ? error.message : error);
    }
  }
  const toScored = (player: (typeof league.starters)[number]) => {
    const ranking = rankingById.get(player.playerId);
    return {
      playerId: player.playerId,
      name: player.name,
      position: player.position,
      team: player.team,
      // Spec: V is the league-scored projection; U rides the roster row from
      // the dashboard build (null when the player has no usage history).
      vegasProjection: ranking?.leagueProjection ?? player.projection,
      usageProjection: player.usageProjection ?? null,
      usageGames: player.usageGames ?? 0,
      injuryStatus: player.injuryStatus,
      isBye: ranking?.isBye ?? player.isBye,
      gamePhase: player.gamePhase,
      vacatedTargetSharePts: vacatedById.get(player.playerId)?.vacatedTargetSharePts ?? 0,
      vacatedCarriesPerGame: vacatedById.get(player.playerId)?.vacatedCarriesPerGame ?? 0,
      actual: player.actual,
      projection: player.projection,
    };
  };

  const evidence = await loadMoveEvidenceIndex(dashboard);
  const swaps = start.map((incoming, index) => {
    const outgoing = sit[index] ?? null;
    const slot = incoming.lineupSlot ?? incoming.position;
    const alternative =
      outgoing
      ?? optimized.bench.find((bench) => eligibleForSlot(bench.position, slot))
      ?? null;
    const scored = scoreStartSit({
      player: toScored(incoming),
      alternative: alternative ? toScored(alternative) : null,
      weights,
    });
    const lineupStub = (player: (typeof league.starters)[number]) => {
      const ranking = rankingById.get(player.playerId);
      const opponent = ranking?.opponent ?? player.opponent ?? null;
      return {
        playerId: player.playerId,
        name: player.name,
        position: player.position,
        team: player.team,
        slot: player.lineupSlot,
        projection: player.projection,
        projectionSource: player.projectionSource,
        projectionRange: ranking?.projectionRange ?? player.projectionRange ?? null,
        usageProjection: player.usageProjection ?? null,
        usageGames: player.usageGames ?? 0,
        gameTime: ranking?.gameTime ?? player.gameTime ?? null,
        opponent,
        strengthOfSchedule: opponentDefenseSos(dashboard, league.id, opponent, player.position),
      };
    };
    const startStub = lineupStub(incoming);
    const sitStub = outgoing ? lineupStub(outgoing) : null;
    return {
      slot,
      verdict: moveVerdict(scored.week),
      start: { ...startStub, evidence: evidence.forPlayer(startStub) },
      sit: sitStub ? { ...sitStub, evidence: evidence.forPlayer(sitStub) } : null,
    };
  });

  return {
    ok: true as const,
    leagueId: league.id,
    week: dashboard.week,
    scoringWindow: "week" as const,
    note: "Labels and scores are deterministic; do not re-rank. The payload carries raw evidence only and no written reasons: compose the explanation from the evidence and name the deciding factor.",
    freshness: await moveFreshness(dashboard),
    currentStarterProjection: Number(beforeProj.toFixed(2)),
    optimizedStarterProjection: Number(afterProj.toFixed(2)),
    projectionDelta: Number((afterProj - beforeProj).toFixed(2)),
    swaps,
    optimizedStarters: optimized.starters.map((p) => ({
      playerId: p.playerId,
      name: p.name,
      position: p.position,
      slot: p.lineupSlot,
      projection: p.projection,
      projectionSource: p.projectionSource,
    })),
  };
}

export async function toolSuggestWaivers(
  ctx: ChatToolContext,
  args: { leagueId: string; limit?: number; position?: string },
) {
  const dashboard = await loadDashboard(ctx);
  const league = requireLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };
  const weights = await loadActiveScoringWeights();
  // Rest-of-season coverage for the graded adds — best-effort, never blocks,
  // and skipped when the remaining chat budget cannot cover the load.
  const rosOptions = !chatRosBudgetAllows(ctx) ? undefined : await loadRosContext(dashboard.season, dashboard.week + 1, regularSeasonEndWeek(league), undefined, chatRosYieldAtMs(ctx))
    .then((context) => context.coveredWeeks.length > 0
      ? { context, byeWeeks: new Map(Object.entries(dashboard.byeWeeks ?? {})) }
      : undefined)
    .catch((error) => {
      console.error("[suggest_waivers] ROS coverage load failed", error instanceof Error ? error.message : error);
      return undefined;
    });
  const result = scoreWaiverSuggestions(dashboard, league, weights, { limit: args.limit, position: args.position, scoringWindow: ctx.scoringWindow, ros: rosOptions });
  const evidence = await loadMoveEvidenceIndex(dashboard);
  return {
    ...result,
    freshness: await moveFreshness(dashboard),
    suggestions: result.suggestions.map((row) => ({
      playerId: row.playerId,
      name: row.name,
      position: row.position,
      team: row.team,
      projection: row.projection,
      value: row.value,
      dropCandidate: row.dropCandidate,
      primaryWindow: row.primaryWindow,
      primaryLabel: row.primaryLabel,
      primaryScore: row.primaryScore,
      verdicts: row.verdicts,
      evidence: evidence.forPlayer({ ...row, team: row.team ?? null }),
      bid: row.bid,
      // Rest-of-season lineup points gained vs the paired drop — null when no
      // week had projection coverage; partial:true names the missing weeks.
      ros: row.ros ?? null,
    })),
  };
}

export async function toolSuggestTrades(
  ctx: ChatToolContext,
  args: { leagueId: string; limit?: number },
) {
  const dashboard = await loadDashboard(ctx);
  const league = requireLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  const limit = Math.min(8, Math.max(1, Math.floor(args.limit ?? 5)));
  const seasonLongAssets = leagueSeasonLongAssets(dashboard, league.id);
  const dynastyAssets = league.seasonLongFormat.isDynasty
    ? leagueAssets(dashboard, league.id)
    : seasonLongAssets;
  const valueById = new Map(seasonLongAssets.map((row) => [row.playerId, row]));
  const dynastyValueById = new Map(dynastyAssets.map((row) => [row.playerId, row.value]));
  // Rest-of-season coverage shared by every idea below — best-effort, and
  // skipped when the remaining chat budget cannot cover the load.
  const rosContext = !chatRosBudgetAllows(ctx) ? null : await loadRosContext(dashboard.season, dashboard.week + 1, regularSeasonEndWeek(league), undefined, chatRosYieldAtMs(ctx))
    .catch((error) => {
      console.error("[suggest_trades] ROS coverage load failed", error instanceof Error ? error.message : error);
      return null;
    });
  const rosWeeks = rosContext && rosContext.coveredWeeks.length > 0 ? rosContext : null;
  const rosByeWeeks = new Map(Object.entries(dashboard.byeWeeks ?? {}));
  const seasonLongValueById = new Map(seasonLongAssets.map((row) => [row.playerId, row.value]));
  const weights = await loadActiveScoringWeights();
  const me = league.tradeTeams.find((team) => team.isUser);
  if (!me) return { ok: false as const, error: "User roster not found in this league." };

  const tradeWindowKey: "week" | "season_long" | "dynasty" =
    ctx.scoringWindow === "week"
      ? "week"
      : ctx.scoringWindow === "dynasty" && league.seasonLongFormat.isDynasty
        ? "dynasty"
        : "season_long";

  const power = league.powerRankingsSeasonLong.length > 0
    ? league.powerRankingsSeasonLong
    : league.powerRankingsWeek;
  const myPower = power.find((row) => row.isUser) ?? null;
  // Needs are ranked against the league average at each position: raw totals would always call tight end the biggest need.
  const myNeeds: readonly SkillPosition[] = myPower ? positionsByNeed(myPower, power) : (["RB", "WR"] as const);
  const mySurplus: readonly SkillPosition[] = myPower ? [...myNeeds].reverse() : (["WR", "RB"] as const);

  type Asset = { playerId: string; name: string; position: string; value: number; teamName: string };
  const myAssets: Asset[] = me.players
    .map((player) => {
      const asset = valueById.get(player.playerId);
      if (!asset) return null;
      return {
        playerId: player.playerId,
        name: player.name,
        position: player.position,
        value: asset.value,
        teamName: me.teamName,
      };
    })
    .filter((row): row is Asset => row != null)
    .sort((a, b) => b.value - a.value);

  // Only players who would start for me count: a backup changes nothing in the lineup. Flex slots count too.
  const startsForMe = startsForRoster(
    me.players,
    league.tradeStarterSlots.length > 0 ? league.tradeStarterSlots : league.starters.map((p) => p.lineupSlot ?? p.position),
    seasonLongValueById,
  );

  type RosDelta = {
    pointsDelta: number;
    coveredWeeks: number[];
    missingWeeks: number[];
    unknownPlayerWeeks: { week: number; players: string[] }[];
    asOf: string | null;
    partial: boolean;
  };
  const ideas: Array<{
    partner: string;
    /** The partner roster the idea was worked out for (team names are not unique). */
    partnerRosterId: number;
    give: Asset[];
    get: Asset[];
    giveTotal: number;
    getTotal: number;
    adjustedGive: number;
    adjustedGet: number;
    margin: number;
    verdicts: {
      week: MoveVerdict;
      seasonLong: MoveVerdict;
      dynasty?: MoveVerdict;
    };
    fairness: ReturnType<typeof scoreTrade>["fairness"] | null;
    utility: {
      marketFairness: ReturnType<typeof scoreTrade>["fairness"] | null;
      yourUtilityDelta: {
        weekLineupPoints: number;
        starterValue: number;
        powerRank: number;
        dynastyStarterValue?: number;
        restOfSeason?: RosDelta | null;
      };
      partnerUtilityDelta: {
        teamName: string;
        weekLineupPoints: number;
        starterValue: number;
        restOfSeason?: RosDelta | null;
      };
    };
    injuryExposure?: {
      designatedPlayers: string[];
      designatedProjectedShare: number | null;
      absentPlayers: string[];
      partialPlayers: string[];
    } | null;
    rosterImpact: {
      week: { lineupPointsBefore: number; lineupPointsAfter: number };
      seasonLong: {
        starterValueBefore: number;
        starterValueAfter: number;
        powerRankBefore: number;
        powerRankAfter: number;
        fillsHole: boolean;
      };
      dynasty?: {
        starterValueBefore: number;
        starterValueAfter: number;
        powerRankBefore: number;
        powerRankAfter: number;
        fillsHole: boolean;
      };
    };
    primaryWindow: "week" | "season_long" | "dynasty";
    primaryLabel: string;
    primaryScore: number;
  }> = [];

  for (const partner of league.tradeTeams.filter((team) => !team.isUser)) {
    const partnerPower = power.find((row) => row.rosterId === partner.rosterId) ?? null;
    const partnerNeeds: readonly SkillPosition[] = partnerPower ? positionsByNeed(partnerPower, power) : mySurplus;
    const theirAssets: Asset[] = partner.players
      .map((player) => {
        const asset = valueById.get(player.playerId);
        if (!asset) return null;
        return {
          playerId: player.playerId,
          name: player.name,
          position: player.position,
          value: asset.value,
          teamName: partner.teamName,
        };
      })
      .filter((row): row is Asset => row != null)
      .sort((a, b) => b.value - a.value);

    const givePool = myAssets.filter(
      (asset) => asset.position === mySurplus[0] || asset.position === partnerNeeds[0],
    );
    const getPool = theirAssets.filter(
      (asset) => (asset.position === myNeeds[0] || asset.position === myNeeds[1]) && startsForMe(asset),
    );
    let best: {
      give: Asset;
      get: Asset;
      ratio: number;
    } | null = null;
    for (const giveCandidate of givePool) {
      for (const getCandidate of getPool) {
        if (giveCandidate.playerId === getCandidate.playerId) continue;
        const denom = Math.max(giveCandidate.value, getCandidate.value, 1);
        const ratio = Math.abs(getCandidate.value - giveCandidate.value) / denom;
        if (ratio > 0.35) continue;
        if (!best || ratio < best.ratio) {
          best = { give: giveCandidate, get: getCandidate, ratio };
        }
      }
    }
    if (!best) continue;

    const give = [best.give];
    const get = [best.get];
    const remap = (
      rows: Asset[],
      map: Map<string, number>,
      fallbackToBoard: boolean,
    ) => rows.map((row) => ({
      ...row,
      value: map.get(row.playerId) ?? (fallbackToBoard ? row.value : 0),
    }));
    const windowTotals = (map: Map<string, number>, fallbackToBoard: boolean) => {
      const giveRows = remap(give, map, fallbackToBoard);
      const getRows = remap(get, map, fallbackToBoard);
      const giveTotal = giveRows.reduce((sum, row) => sum + row.value, 0);
      const getTotal = getRows.reduce((sum, row) => sum + row.value, 0);
      const adjustment = waiverAdjustments(giveRows, getRows);
      return {
        giveRows,
        getRows,
        giveTotal,
        getTotal,
        adjustedGive: giveTotal + adjustment.give,
        adjustedGet: getTotal + adjustment.get,
      };
    };
    const seasonLongTotals = windowTotals(
      seasonLongValueById,
      !league.seasonLongFormat.isDynasty,
    );
    const dynastyTotals = league.seasonLongFormat.isDynasty
      ? windowTotals(dynastyValueById, true)
      : null;
    // Display totals use Season Long (redraft twin) values.
    const giveTotal = seasonLongTotals.giveTotal;
    const getTotal = seasonLongTotals.getTotal;
    const adjustedGive = seasonLongTotals.adjustedGive;
    const adjustedGet = seasonLongTotals.adjustedGet;
    const margin = adjustedGet - adjustedGive;
    const myRank = myPower?.rank ?? 1;
    const giveIds = new Set(give.map((row) => row.playerId));
    const fillsHole = best.get.position === myNeeds[0];
    const projectionById = new Map(
      dashboard.rankings
        .filter((row) => row.leagueId === league.id)
        .map((row) => [row.playerId, row.leagueProjection]),
    );
    for (const player of me.players) {
      if (!projectionById.has(player.playerId)) {
        projectionById.set(player.playerId, player.projection);
      }
    }
    const slots = league.tradeStarterSlots.length > 0
      ? league.tradeStarterSlots
      : league.starters.map((p) => p.lineupSlot ?? p.position);
    const rosterPlayers = me.players.map((player) => ({
      playerId: player.playerId,
      name: player.name,
      position: player.position,
      team: player.team,
      injuryStatus: player.injuryStatus,
      lineupSlot: player.lineupSlot,
      isStarter: player.isStarter,
      projection: player.projection ?? projectionById.get(player.playerId) ?? null,
      actual: player.actual,
    }));
    const incoming = get.map((asset) => ({
      playerId: asset.playerId,
      name: asset.name,
      position: asset.position,
      lineupSlot: null as string | null,
      isStarter: false,
      projection: projectionById.get(asset.playerId) ?? null,
      actual: null as number | null,
    }));
    const lineup = tradeLineupBeforeAfter({
      roster: rosterPlayers,
      slots,
      giveIds,
      incoming,
    });
    const afterPlayers = [
      ...rosterPlayers.filter((player) => !giveIds.has(player.playerId)),
      ...incoming,
    ];
    const slBefore = optimizeValueTradeRoster(rosterPlayers, slots, seasonLongValueById);
    const slAfter = optimizeValueTradeRoster(afterPlayers, slots, seasonLongValueById);
    const dyBefore = dynastyTotals
      ? optimizeValueTradeRoster(rosterPlayers, slots, dynastyValueById)
      : null;
    const dyAfter = dynastyTotals
      ? optimizeValueTradeRoster(afterPlayers, slots, dynastyValueById)
      : null;
    // Partner utility: the deal's before/after effect on the other roster too.
    const partnerPlayers = partner.players.map((player) => ({
      playerId: player.playerId,
      name: player.name,
      position: player.position,
      team: player.team,
      injuryStatus: player.injuryStatus,
      lineupSlot: player.lineupSlot,
      isStarter: player.isStarter,
      projection: player.projection ?? projectionById.get(player.playerId) ?? null,
      actual: player.actual,
    }));
    const partnerIncoming = give.map((asset) => ({
      playerId: asset.playerId,
      name: asset.name,
      position: asset.position,
      lineupSlot: null as string | null,
      isStarter: false,
      projection: projectionById.get(asset.playerId) ?? null,
      actual: null as number | null,
    }));
    const partnerLineup = tradeLineupBeforeAfter({
      roster: partnerPlayers,
      slots,
      giveIds: new Set(get.map((row) => row.playerId)),
      incoming: partnerIncoming,
    });
    const partnerAfterPlayers = [
      ...partnerPlayers.filter((player) => !get.some((row) => row.playerId === player.playerId)),
      ...partnerIncoming,
    ];
    const partnerSlBefore = optimizeValueTradeRoster(partnerPlayers, slots, seasonLongValueById);
    const partnerSlAfter = optimizeValueTradeRoster(partnerAfterPlayers, slots, seasonLongValueById);
    // Rest-of-season lineup points for both sides, excluding and disclosing
    // weeks where any player on either roster has no projection row (and no
    // schedule bye), plus descriptive injury exposure for the involved
    // assets — current designations only, not a risk score.
    let yourRos: RosDelta | null = null;
    let partnerRos: RosDelta | null = null;
    let ideaExposure: { designatedPlayers: string[]; designatedProjectedShare: number | null; absentPlayers: string[]; partialPlayers: string[] } | null = null;
    if (rosWeeks) {
      // Team lookup spans every roster in the league: an incoming player whose
      // team is missing here turns his known bye into an excluded unknown week.
      const rosTeamById = new Map(
        [...rosterPlayers, ...league.tradeTeams.flatMap((team) => team.players)].map((p) => [p.playerId, p.team ?? ""] as const),
      );
      const own = rosLineupDelta({
        before: rosterPlayers,
        after: afterPlayers,
        slots,
        league,
        ros: rosWeeks,
        byeWeeks: rosByeWeeks,
        teamById: rosTeamById,
        nameById: new Map(rosterPlayers.map((p) => [p.playerId, p.name])),
      });
      yourRos = {
        pointsDelta: own.totalDelta,
        coveredWeeks: rosWeeks.coveredWeeks,
        missingWeeks: rosWeeks.missingWeeks,
        unknownPlayerWeeks: own.unknownPlayerWeeks,
        asOf: rosWeeks.asOf,
        partial: rosWeeks.missingWeeks.length > 0 || own.unknownPlayerWeeks.length > 0,
      };
      const theirs = rosLineupDelta({ before: partnerPlayers, after: partnerAfterPlayers, slots, league, ros: rosWeeks, byeWeeks: rosByeWeeks, teamById: rosTeamById });
      partnerRos = {
        pointsDelta: theirs.totalDelta,
        coveredWeeks: rosWeeks.coveredWeeks,
        missingWeeks: rosWeeks.missingWeeks,
        unknownPlayerWeeks: theirs.unknownPlayerWeeks,
        asOf: rosWeeks.asOf,
        partial: rosWeeks.missingWeeks.length > 0 || theirs.unknownPlayerWeeks.length > 0,
      };
      const statusById = new Map(
        [...rosterPlayers, ...partnerPlayers].map((p) => [p.playerId, p.injuryStatus ?? null] as const),
      );
      ideaExposure = injuryExposureFacts({
        roster: rosterPlayers.map((p) => ({ playerId: p.playerId, name: p.name, position: p.position, team: p.team, injuryStatus: p.injuryStatus })),
        involved: [...give, ...get].map((a) => ({
          playerId: a.playerId,
          name: a.name,
          position: a.position,
          injuryStatus: statusById.get(a.playerId) ?? null,
        })),
        ros: rosWeeks,
        league,
        isDesignated: (status) => status != null && status !== "",
        byeWeeks: rosByeWeeks,
        teamById: rosTeamById,
      });
    }
    const move = scoreTrade({
      week: {
        yourLineupBefore: lineup.before,
        yourLineupAfter: lineup.after,
        partnerLineupBefore: partnerLineup.before,
        partnerLineupAfter: partnerLineup.after,
      },
      seasonLong: {
        give: seasonLongTotals.giveRows,
        get: seasonLongTotals.getRows,
        yourStarterValueBefore: Math.max(1, slBefore.score),
        yourStarterValueAfter: slAfter.score,
        yourPowerRankBefore: myRank,
        yourPowerRankAfter: margin >= 0 ? Math.max(1, myRank - 1) : myRank + 1,
        fillsHole,
      },
      dynasty: dynastyTotals && dyBefore && dyAfter
        ? {
          give: dynastyTotals.giveRows,
          get: dynastyTotals.getRows,
          yourStarterValueBefore: Math.max(1, dyBefore.score),
          yourStarterValueAfter: dyAfter.score,
          yourPowerRankBefore: myRank,
          yourPowerRankAfter: (dynastyTotals.adjustedGet - dynastyTotals.adjustedGive) >= 0
            ? Math.max(1, myRank - 1)
            : myRank + 1,
          fillsHole,
        }
        : undefined,
      isDynasty: league.seasonLongFormat.isDynasty,
      weights,
    });
    const primary =
      tradeWindowKey === "week"
        ? move.week
        : tradeWindowKey === "dynasty" && move.dynasty
          ? move.dynasty
          : move.seasonLong;
    ideas.push({
      partner: partner.teamName,
      partnerRosterId: partner.rosterId,
      give,
      get,
      giveTotal,
      getTotal,
      adjustedGive,
      adjustedGet,
      margin,
      verdicts: {
        week: moveVerdict(move.week),
        seasonLong: moveVerdict(move.seasonLong),
        ...(move.dynasty ? { dynasty: moveVerdict(move.dynasty) } : {}),
      },
      fairness: move.fairness ?? null,
      utility: {
        marketFairness: move.fairness ?? null,
        yourUtilityDelta: {
          weekLineupPoints: lineup.after - lineup.before,
          starterValue: slAfter.score - Math.max(1, slBefore.score),
          powerRank: (margin >= 0 ? Math.max(1, myRank - 1) : myRank + 1) - myRank,
          ...(dynastyTotals && dyBefore && dyAfter
            ? { dynastyStarterValue: dyAfter.score - Math.max(1, dyBefore.score) }
            : {}),
          restOfSeason: yourRos,
        },
        partnerUtilityDelta: {
          teamName: partner.teamName,
          weekLineupPoints: partnerLineup.after - partnerLineup.before,
          starterValue: partnerSlAfter.score - Math.max(1, partnerSlBefore.score),
          restOfSeason: partnerRos,
        },
      },
      injuryExposure: ideaExposure,
      // The raw roster effects the labels are computed from: a value gap
      // alone does not explain a trade verdict when starter value or power
      // rank moves the other way.
      rosterImpact: {
        week: { lineupPointsBefore: lineup.before, lineupPointsAfter: lineup.after },
        seasonLong: {
          starterValueBefore: Math.max(1, slBefore.score),
          starterValueAfter: slAfter.score,
          powerRankBefore: myRank,
          powerRankAfter: margin >= 0 ? Math.max(1, myRank - 1) : myRank + 1,
          fillsHole,
        },
        ...(dynastyTotals && dyBefore && dyAfter
          ? {
            dynasty: {
              starterValueBefore: Math.max(1, dyBefore.score),
              starterValueAfter: dyAfter.score,
              powerRankBefore: myRank,
              powerRankAfter: (dynastyTotals.adjustedGet - dynastyTotals.adjustedGive) >= 0
                ? Math.max(1, myRank - 1)
                : myRank + 1,
              fillsHole,
            },
          }
          : {}),
      },
      primaryWindow: tradeWindowKey,
      primaryLabel: primary.label,
      primaryScore: primary.score,
    });
  }

  ideas.sort((a, b) => Math.abs(a.margin) - Math.abs(b.margin) || b.getTotal - a.getTotal);

  return {
    ok: true as const,
    leagueId: league.id,
    formatKey: league.seasonLongFormat.key,
    scoringWindow: tradeWindowKey,
    note: "Labels and scores are deterministic; do not re-rank. The payload carries the values and margins behind each idea and no written reasons: compose the explanation yourself and name the deciding factor. marketContext lists what this league has actually traded recently — frame the suggestions against it when it is non-null. utility separates market fairness (value z) from yourUtilityDelta (your lineup/starter-value/power-rank change) and partnerUtilityDelta (the other roster's change). utility.*.restOfSeason is the lineup-points change summed over weeks with full projection coverage: partial:true means some weeks are not counted (missingWeeks names weeks with no data at all; unknownPlayerWeeks names weeks where a player on either roster has no projection and was not on a schedule bye), and a null restOfSeason means 'no projection coverage', not zero. Optimized ROS comparisons cover only QB, RB, WR, TE, K and DEF: positions the lineup optimizer never starts (such as individual defensive players) are excluded from the comparison entirely, not treated as unknown. injuryExposure lists current designations and the share of remaining projected points they carry; it is descriptive, not a risk score: absentPlayers names players with no usable projection in any covered week, partialPlayers names players missing a covered non-bye week.",
    freshness: await moveFreshness(dashboard),
    marketContext: await loadTradeMarketContext(ctx, league.id, []),
    myNeeds,
    mySurplus,
    suggestions: ideas.slice(0, limit),
  };
}

export async function toolGetDraftInfo(ctx: ChatToolContext, args: { leagueId: string }) {
  const dashboard = await loadDashboard(ctx);
  const league = requireLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  const me = league.tradeTeams.find((team) => team.isUser);
  const ownedPicks = (me?.ownedPicks ?? []).map((pick) => ({
    playerId: pick.playerId,
    name: pick.name,
    value: pick.value,
    overallRank: pick.overallRank,
    positionRank: pick.positionRank,
  }));

  const marketPicks = dashboard.seasonLongRankings
    .filter((row) => row.formatKey === league.seasonLongFormat.key && row.position === "PICK")
    .slice(0, 24)
    .map((row) => ({
      playerId: row.playerId,
      name: row.name,
      value: row.value,
      overallRank: row.overallRank,
    }));

  let draftMarket: unknown = null;
  try {
    const rows = await db
      .select({
        cacheKey: schema.sourceCache.cacheKey,
        payload: schema.sourceCache.payload,
        fetchedAt: schema.sourceCache.fetchedAt,
      })
      .from(schema.sourceCache)
      .where(sql`${schema.sourceCache.cacheKey} like ${"draft-market-signals-v1:%"}`)
      .orderBy(desc(schema.sourceCache.fetchedAt))
      .limit(1);
    const row = rows[0];
    if (row) {
      draftMarket = {
        cacheKey: row.cacheKey,
        fetchedAt: row.fetchedAt.toISOString(),
        payload: decodeSourceCachePayload(row.payload),
      };
    }
  } catch {
    draftMarket = null;
  }

  return {
    ok: true as const,
    leagueId: league.id,
    isDynasty: league.seasonLongFormat.isDynasty,
    formatKey: league.seasonLongFormat.key,
    ownedPicks,
    marketPickBoard: marketPicks,
    draftMarket,
  };
}

const newsSchema = z
  .object({
    leagueId: z.string().min(1).max(80).optional(),
    scope: z.enum(["player", "roster", "opponent", "league"]).optional(),
    playerId: z.string().min(1).max(80).optional(),
    playerName: z.string().min(1).max(120).optional(),
    limit: z.number().int().positive().max(30).optional(),
  })
  .strict();
const playerScopeSchema = z
  .object({
    playerId: z.string().min(1).max(80).optional(),
    playerName: z.string().min(1).max(120).optional(),
    leagueId: z.string().min(1).max(80).optional(),
  })
  .strict();
const projectionsSchema = z
  .object({
    leagueId: z.string().min(1).max(80).optional(),
    scope: z.enum(["player", "roster"]).optional(),
    playerId: z.string().min(1).max(80).optional(),
    playerName: z.string().min(1).max(120).optional(),
  })
  .strict();
const valueHistorySchema = z
  .object({
    leagueId: z.string().min(1).max(80).optional(),
    playerId: z.string().min(1).max(80).optional(),
    playerName: z.string().min(1).max(120).optional(),
    formatKey: z.string().min(1).max(80).optional(),
    maxPoints: z.number().int().positive().max(40).optional(),
  })
  .strict();
const propBoardSchema = z
  .object({
    leagueId: z.string().min(1).max(80).optional(),
    position: z.string().min(1).max(8).optional(),
    stat: z.string().min(1).max(40).optional(),
    limit: z.number().int().positive().max(30).optional(),
  })
  .strict();
const leagueOnlySchema = z.object({ leagueId: z.string().min(1).max(80) }).strict();
const waiversSchema = z
  .object({
    leagueId: z.string().min(1).max(80),
    limit: z.number().int().positive().max(20).optional(),
    position: z.string().min(1).max(8).optional(),
  })
  .strict();
const tradesSuggestSchema = z
  .object({
    leagueId: z.string().min(1).max(80),
    limit: z.number().int().positive().max(8).optional(),
  })
  .strict();

export async function dispatchExtendedChatTool(
  name: string,
  rawArgs: unknown,
  ctx: ChatToolContext,
): Promise<unknown | null> {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  switch (name) {
    case "get_player_news": {
      const parsed = newsSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetPlayerNews(ctx, parsed.data);
    }
    case "get_player_advanced": {
      const parsed = playerScopeSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetPlayerAdvanced(ctx, parsed.data);
    }
    case "get_projections": {
      const parsed = projectionsSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetProjections(ctx, parsed.data);
    }
    case "get_prop_board": {
      const parsed = propBoardSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetPropBoard(ctx, parsed.data);
    }
    case "get_value_history": {
      const parsed = valueHistorySchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetValueHistory(ctx, parsed.data);
    }
    case "suggest_lineup": {
      const parsed = leagueOnlySchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolSuggestLineup(ctx, parsed.data);
    }
    case "suggest_waivers": {
      const parsed = waiversSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolSuggestWaivers(ctx, parsed.data);
    }
    case "suggest_trades": {
      const parsed = tradesSuggestSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolSuggestTrades(ctx, parsed.data);
    }
    case "get_draft_info": {
      const parsed = leagueOnlySchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetDraftInfo(ctx, parsed.data);
    }
    default:
      return null;
  }
        }
