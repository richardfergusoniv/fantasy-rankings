/**
 * Chat tools. Prefer the signed-in user's dashboard cache and
 * existing source_cache / shared news tables. Preference tools write
 * only to chat_preferences (see chat-preferences.ts).
 */
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { weeklyOpponentRosterId } from "./opponent-roster.js";
import type { Dashboard } from "./dashboard-schemas.js";
import { loadOrBuildUserDashboard, readUserDashboardCache, ROS_LOAD_MIN_REMAINING_MS } from "./dashboard-build.js";
import { remainingMsUntil } from "./actual-stats-candidates.js";
import { db, schema } from "./db.js";
import { DYNASTY_NEWS_TAG, isSleeperTimestampOnlyNews } from "./player-news-filters.js";
import { retentionCutoff } from "./player-news-shared.js";
import {
  BOOM_BUST_SEASONS,
  canonicalTeam,
  buildBoomBustSeries,
  hasSleeperGameParticipation,
  loadSleeperPlayerWeeklySeason,
  scoreProjectedPlayerStats,
  sleeperActualStats,
} from "./sleeper.js";
import {
  optimizeTradeRoster,
  optimizeValueTradeRoster,
  type OptimizablePlayer,
} from "./lineup-optimizer.js";
import { moveVerdict, scoreTrade } from "./move-scoring.js";
import { injuryExposureFacts, loadRosContext, regularSeasonEndWeek, rosLineupDelta } from "./ros.js";
import { teamOutlook, winPercent, winProbability } from "./win-probability.js";
import { redraftTwinFormat } from "./season-long-format.js";
import { loadActiveScoringWeights } from "./scoring-jobs.js";
import { loadHistoricalTrades, type HistoricalTrades } from "./trades.js";
import { positionsByNeed } from "./trade-needs.js";
import { LEAGUE_CHAT_TOOL_DEFINITIONS } from "./chat-tools-league-defs.js";
import { dispatchLeagueChatTool } from "./chat-tools-league.js";
import {
  dispatchPreferenceChatTool,
  PREFERENCE_CHAT_TOOL_DEFINITIONS,
} from "./chat-preferences.js";
import { loadPropLineWeek } from "./prop-line-week.js";
import {
  dispatchExtendedChatTool,
  EXTENDED_CHAT_TOOL_DEFINITIONS,
} from "./chat-tools-extended.js";

/** Week N lineup scores + optimized boards before/after a trade. */
export function tradeLineupBeforeAfter<T extends OptimizablePlayer>(args: {
  roster: T[];
  slots: string[];
  giveIds: ReadonlySet<string>;
  incoming: ReadonlyArray<T>;
}) {
  const beforeRoster = optimizeTradeRoster(args.roster, args.slots);
  const afterPlayers = [
    ...args.roster.filter((player) => !args.giveIds.has(player.playerId)),
    ...args.incoming,
  ];
  const afterRoster = optimizeTradeRoster(afterPlayers, args.slots);
  return {
    before: beforeRoster.score,
    after: afterRoster.score,
    beforeRoster,
    afterRoster,
  };
}

export type ChatToolContext = {
  userId: string;
  sleeperUserId: string;
  /** Lazy dashboard promise shared across tool calls in one question. */
  dashboardPromise?: Promise<Dashboard>;
  /** Ranking window the user is viewing — drives which score the model explains. */
  scoringWindow?: "week" | "season_long" | "dynasty";
  /** Wall-clock instant the chat answer is due; optional ROS loading stops when the remaining budget cannot cover it. */
  chatDeadlineAtMs?: number;
  /**
   * League the user is currently viewing (resolved server-side). Used as the
   * default when a tool call omits leagueId, instead of always leagues[0].
   */
  defaultLeagueId?: string;
};

/**
 * Instant by which optional ROS evidence must yield: the chat deadline minus
 * a reserve for serializing the tool result and the model's final answer, so
 * ROS loading never consumes the time the answer itself needs.
 */
export function chatRosYieldAtMs(ctx: ChatToolContext): number | undefined {
  return ctx.chatDeadlineAtMs == null ? undefined : ctx.chatDeadlineAtMs - ROS_LOAD_MIN_REMAINING_MS;
}

/**
 * Optional ROS evidence lives inside the chat deadline: a slow projection
 * pull must not eat the remaining answer budget, so loading starts only when
 * the remaining time before the yield instant covers it, and the tool answers
 * without ROS otherwise.
 */
export function chatRosBudgetAllows(ctx: ChatToolContext): boolean {
  const yieldAtMs = chatRosYieldAtMs(ctx);
  if (yieldAtMs == null) return true;
  const remainingMs = remainingMsUntil(yieldAtMs);
  if (remainingMs >= ROS_LOAD_MIN_REMAINING_MS) return true;
  console.error("[chat] skipping optional ROS loading: remaining chat budget", remainingMs, "ms");
  return false;
}

export type OpenAiToolDefinition = {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export const CHAT_TOOL_DEFINITIONS: OpenAiToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "get_my_leagues",
      description:
        "List the signed-in user's leagues with roster players, FantasyCalc values, this week's projections, the user's standing (rank, points for/against, playoff seed or games out) and waiver status (FAAB budget remaining, waiver position).",
      parameters: {
        type: "object",
        properties: {
          leagueId: {
            type: "string",
            description: "Optional Sleeper league id. Omit to return every league.",
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_player_card",
      description:
        "Player card: values, weekly/season projections, Boom/Bust summary, and recent news. Prefer playerId when known.",
      parameters: {
        type: "object",
        properties: {
          playerId: { type: "string", description: "Sleeper player id" },
          playerName: { type: "string", description: "Player name to search when id is unknown" },
          leagueId: { type: "string", description: "Optional league for scoring / boom-bust context" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_power_rankings",
      description:
        "Power rankings for a league (weekly, season-long, or dynasty), including league-average totals, plus the actual league standings (record, points for/against, playoff seeds, games out) and playoff settings.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          horizon: {
            type: "string",
            enum: ["week", "season_long", "dynasty"],
            description: "Defaults to week",
          },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_trade_history",
      description: "Recent completed trades for a league (uses the app's cached trade history).",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          season: { type: "number", description: "Optional season filter" },
          limit: { type: "number", description: "Max trades to return (default 15, max 40)" },
        },
        required: ["leagueId"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "evaluate_trade",
      description:
        "Evaluate a two-sided trade with deterministic move-scoring labels and fair-trade z bands. Explain the scores; never change them. The result carries the values behind the verdict and no written reasons; compose the explanation yourself from the values and margins, and use marketContext — what this league has actually traded for the same positions — to say whether a deal like this has been accepted here.",
      parameters: {
        type: "object",
        properties: {
          leagueId: { type: "string" },
          givePlayerIds: {
            type: "array",
            items: { type: "string" },
            description: "Assets the user would send",
          },
          getPlayerIds: {
            type: "array",
            items: { type: "string" },
            description: "Assets the user would receive",
          },
        },
        required: ["leagueId", "givePlayerIds", "getPlayerIds"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "get_week_matchup",
      description: "This week's projections and matchup for the user's team in a league (starters, bench, opponent), the user's win chance this week (the same model as the Matchup screen) with both teams' likely score ranges, each player's game line (spread, over/under, implied team points) and both teams' standings.",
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
  ...EXTENDED_CHAT_TOOL_DEFINITIONS,
  ...LEAGUE_CHAT_TOOL_DEFINITIONS,
  ...PREFERENCE_CHAT_TOOL_DEFINITIONS,
];

export const CHAT_TOOL_NAMES = CHAT_TOOL_DEFINITIONS.map((tool) => tool.function.name);

const WAIVER_VALUE_FRACTION = 0.6982;
const WAIVER_SPOT_CAP = 753;
const WAIVER_SPOT_CAP_STEP = 0.23;

/** FantasyCalc waiver-spot credit used by the trade calculator UI. */
export function waiverAdjustments(
  give: ReadonlyArray<{ value: number }>,
  get: ReadonlyArray<{ value: number }>,
): { give: number; get: number } {
  if (give.length === 0 || get.length === 0 || give.length === get.length) {
    return { give: 0, get: 0 };
  }
  const fewerIsGive = give.length < get.length;
  const more = fewerIsGive ? get : give;
  const gap = Math.abs(give.length - get.length);
  const cheapest = [...more].sort((a, b) => a.value - b.value).slice(0, gap);
  const credit = cheapest.reduce(
    (sum, asset, index) =>
      sum
      + Math.floor(
        Math.min(asset.value * WAIVER_VALUE_FRACTION, WAIVER_SPOT_CAP + index * WAIVER_SPOT_CAP_STEP),
      ),
    0,
  );
  return fewerIsGive ? { give: credit, get: 0 } : { give: 0, get: credit };
}

export async function loadDashboard(ctx: ChatToolContext): Promise<Dashboard> {
  if (!ctx.dashboardPromise) {
    ctx.dashboardPromise = (async () => {
      const cached = await readUserDashboardCache(ctx.sleeperUserId);
      if (cached?.dashboard) return cached.dashboard;
      const built = await loadOrBuildUserDashboard(ctx.sleeperUserId, false, ctx.userId);
      return built.dashboard;
    })();
  }
  return ctx.dashboardPromise;
}

/** Freshness markers for the move tools: when the dashboard behind the verdicts was built, and the as-of stamps of the projection and value boards it was built from. Injury statuses ride the dashboard build, so dashboardAsOf is their age too. */
export async function moveFreshness(dashboard: Dashboard) {
  let propsPulledAt: string | null = null;
  try {
    const propWeek = await loadPropLineWeek({ season: dashboard.season, week: dashboard.week });
    propsPulledAt = propWeek.pulledAt ?? null;
  } catch {
    propsPulledAt = null;
  }
  return {
    dashboardAsOf: dashboard.asOf,
    projectionsAsOf: dashboard.rankingsAsOf,
    valuesAsOf: dashboard.fantasyCalcAsOf,
    propsPulledAt,
  };
}

/** Opponent defense vs this player's position — same SOS table the Matchups tab uses. */
export function opponentDefenseSos(
  dashboard: Dashboard,
  leagueId: string | null | undefined,
  opponent: string | null | undefined,
  position: string | null | undefined,
): { avg: number; rank: number } | null {
  if (!leagueId || !opponent || !position) return null;
  if (position !== "QB" && position !== "RB" && position !== "WR" && position !== "TE") return null;
  const sos = dashboard.strengthOfSchedule.find((row) => row.leagueId === leagueId) ?? null;
  const cell = sos?.table[opponent]?.[position] ?? null;
  if (!cell) return null;
  return { avg: cell.avg, rank: cell.rank };
}

export function findLeague(dashboard: Dashboard, leagueId: string) {
  return dashboard.leagues.find((league) => league.id === leagueId) ?? null;
}

/**
 * Resolve which league a tool should use when leagueId was omitted or when
 * falling through after an optional league arg. Prefer the viewing league from
 * the chat context over dashboard.leagues[0]. When a viewing league id is set
 * but missing from the dashboard, return null — do not silently switch leagues.
 */
export function defaultToolLeague(
  dashboard: Dashboard,
  ctx: ChatToolContext,
  options?: { preferRosterOf?: string },
): Dashboard["leagues"][number] | null {
  if (ctx.defaultLeagueId) {
    return findLeague(dashboard, ctx.defaultLeagueId);
  }
  if (options?.preferRosterOf) {
    const rosterHit = dashboard.leagues.find((item) =>
      item.rosteredPlayerIds.includes(options.preferRosterOf!),
    );
    if (rosterHit) return rosterHit;
  }
  return dashboard.leagues[0] ?? null;
}

/** This week's spread / total / implied points for an NFL team, or null. */
export function gameLineForTeam(dashboard: Dashboard, team: string | null) {
  if (!team) return null;
  const canonical = canonicalTeam(team);
  const line = (dashboard.gameLines ?? []).find((row) => row.team === canonical);
  return line
    ? { opponent: line.opponent, isHome: line.isHome, spread: line.spread, total: line.total, impliedPoints: line.impliedPoints }
    : null;
}

/** A team's row in the league table (rank, PF/PA, playoff position). */
function standingFor(league: Dashboard["leagues"][number], match: (row: Dashboard["leagues"][number]["standings"][number]) => boolean) {
  const row = (league.standings ?? []).find(match);
  if (!row) return null;
  return {
    rank: row.rank,
    teams: league.standings.length,
    record: { wins: row.wins, losses: row.losses, ties: row.ties },
    pointsFor: row.pointsFor,
    pointsAgainst: row.pointsAgainst,
    playoffSeed: row.playoffSeed,
    gamesOutOfPlayoffs: row.gamesOutOfPlayoffs,
    playoffTeams: league.playoffs?.teams ?? null,
    playoffPositionKnown: league.playoffs?.positionKnown ?? true,
  };
}

export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function leagueAssets(dashboard: Dashboard, leagueId: string) {
  const league = findLeague(dashboard, leagueId);
  if (!league) return [];
  const formatKey = league.seasonLongFormat.key;
  return dashboard.seasonLongRankings.filter((row) => row.formatKey === formatKey);
}

/** Season Long values: redraft twin in dynasty leagues, else the league format. */
export function leagueSeasonLongAssets(dashboard: Dashboard, leagueId: string) {
  const league = findLeague(dashboard, leagueId);
  if (!league) return [];
  if (!league.seasonLongFormat.isDynasty) return leagueAssets(dashboard, leagueId);
  const twinKey = redraftTwinFormat(league.seasonLongFormat).key;
  // Never fall back to dynasty values — an empty twin board means zeros.
  return dashboard.seasonLongRankings.filter((row) => row.formatKey === twinKey);
}

function rosterPlayerSummary(
  player: {
    playerId: string;
    name: string;
    team: string | null;
    position: string;
    projection: number | null;
    injuryStatus: string | null;
    isStarter: boolean;
    gameTime?: string | null;
  },
  valueById: Map<string, number>,
) {
  return {
    playerId: player.playerId,
    name: player.name,
    team: player.team,
    position: player.position,
    projection: player.projection,
    value: valueById.get(player.playerId) ?? null,
    injuryStatus: player.injuryStatus,
    isStarter: player.isStarter,
    gameTime: player.gameTime ?? null,
  };
}

async function toolGetMyLeagues(ctx: ChatToolContext, args: { leagueId?: string }) {
  const dashboard = await loadDashboard(ctx);
  const leagues = args.leagueId
    ? dashboard.leagues.filter((league) => league.id === args.leagueId)
    : dashboard.leagues;
  if (leagues.length === 0) {
    return { ok: false as const, error: args.leagueId ? "League not found for this user." : "No leagues on the dashboard." };
  }
  return {
    ok: true as const,
    season: dashboard.season,
    week: dashboard.week,
    leagues: leagues.map((league) => {
      const assets = leagueAssets(dashboard, league.id);
      const valueById = new Map(assets.map((row) => [row.playerId, row.value]));
      const userTeam = league.tradeTeams.find((team) => team.isUser);
      const roster = [...league.starters, ...league.bench].map((player) =>
        rosterPlayerSummary(player, valueById),
      );
      const picks = (userTeam?.ownedPicks ?? []).map((pick) => ({
        playerId: pick.playerId,
        name: pick.name,
        position: "PICK" as const,
        value: pick.value,
      }));
      return {
        leagueId: league.id,
        name: league.name,
        scoringLabel: league.scoringLabel,
        isDynasty: league.seasonLongFormat.isDynasty,
        record: league.record,
        standing: standingFor(league, (row) => row.isUser),
        waivers: league.waivers ?? null,
        teamProjection: league.teamProjection,
        teamActual: league.teamActual,
        roster,
        ownedPicks: picks,
      };
    }),
  };
}

async function loadPlayerNews(playerId: string, isDynastyContext: boolean, limit = 8) {
  try {
    const cutoff = retentionCutoff();
    const rows = await db
      .select({
        id: schema.sharedPlayerNews.id,
        playerId: schema.sharedPlayerNews.playerId,
        player: schema.sharedPlayerNews.player,
        team: schema.sharedPlayerNews.team,
        change: schema.sharedPlayerNews.change,
        newsType: schema.sharedPlayerNews.newsType,
        roleContext: schema.sharedPlayerNews.roleContext,
        signal: schema.sharedPlayerNews.signal,
        tags: schema.sharedPlayerNews.tags,
        sourceLabel: schema.sharedPlayerNews.sourceLabel,
        sourceUrl: schema.sharedPlayerNews.sourceUrl,
        publishedAt: schema.sharedPlayerNews.publishedAt,
        createdAt: schema.sharedPlayerNews.createdAt,
        source: schema.sharedPlayerNews.source,
      })
      .from(schema.sharedPlayerNews)
      .where(
        and(
          eq(schema.sharedPlayerNews.playerId, playerId),
          eq(schema.sharedPlayerNews.scope, "player"),
          or(
            and(
              sql`${schema.sharedPlayerNews.publishedAt} is not null`,
              gt(schema.sharedPlayerNews.publishedAt, cutoff),
            ),
            and(
              isNull(schema.sharedPlayerNews.publishedAt),
              gt(schema.sharedPlayerNews.createdAt, cutoff),
            ),
          ),
          ...(isDynastyContext
            ? []
            : [sql`NOT (${DYNASTY_NEWS_TAG} = ANY(${schema.sharedPlayerNews.tags}))`]),
        ),
      )
      .orderBy(desc(sql`coalesce(${schema.sharedPlayerNews.publishedAt}, ${schema.sharedPlayerNews.createdAt})`))
      .limit(Math.max(limit * 2, 16));

    return rows
      .filter((row) => !isSleeperTimestampOnlyNews(row))
      .slice(0, limit)
      .map((row) => ({
        change: row.change,
        newsType: row.newsType,
        roleContext: row.roleContext,
        signal: row.signal,
        tags: row.tags ?? [],
        sourceLabel: row.sourceLabel,
        sourceUrl: row.sourceUrl,
        // publishedAt is the source's publication time and may be null for
        // undated sources — never present ingestedAt (when the row was stored)
        // as the news date; label those items undated instead.
        publishedAt: row.publishedAt?.toISOString() ?? null,
        ingestedAt: row.createdAt.toISOString(),
        source: row.source,
      }));
  } catch {
    return [];
  }
}

export async function loadBoomBustSummary(args: {
  leagueId: string;
  playerId: string;
  position: "QB" | "RB" | "WR" | "TE";
  scoringSettings: Record<string, number> | undefined;
}) {
  if (!args.scoringSettings) {
    return { status: "unavailable" as const, reason: "League scoring settings missing from dashboard." };
  }
  try {
    const seasons = BOOM_BUST_SEASONS.slice(0, 1);
    const results = await Promise.allSettled(
      seasons.map(async (season) => ({
        season,
        rows: await loadSleeperPlayerWeeklySeason(args.playerId, season),
      })),
    );
    const games: Array<{ season: number; week: number; points: number }> = [];
    for (const [index, result] of results.entries()) {
      const season = seasons[index];
      if (season === undefined || result.status === "rejected") continue;
      for (const row of result.value.rows) {
        const week = Number(row.week);
        if (!Number.isInteger(week) || week < 1 || week > 18 || !hasSleeperGameParticipation(row)) continue;
        games.push({
          season,
          week,
          points: scoreProjectedPlayerStats(args.position, sleeperActualStats(row), args.scoringSettings),
        });
      }
    }
    if (games.length === 0) return { status: "unavailable" as const, reason: "No scored weekly games found." };
    const series = buildBoomBustSeries(games, "ok");
    // Last-N league-scored games (chronological) so free models can quote
    // week-by-week tallies without inventing numbers from aggregates alone.
    const weeklyScores = series.weeklyScores.slice(-8);
    return {
      status: series.status,
      floor: series.floor,
      median: series.median,
      mean: series.mean,
      ceiling: series.ceiling,
      games: games.length,
      weeklyScores,
    };
  } catch {
    return { status: "unavailable" as const, reason: "Boom/Bust could not be loaded." };
  }
}

function findRosterPlayer(
  dashboard: Dashboard,
  playerId: string,
): { playerId: string; name: string; team: string | null; position: string; injuryStatus: string | null } | null {
  for (const league of dashboard.leagues) {
    for (const player of [...league.starters, ...league.bench]) {
      if (player.playerId === playerId) {
        return {
          playerId: player.playerId,
          name: player.name,
          team: player.team,
          position: player.position,
          injuryStatus: player.injuryStatus,
        };
      }
    }
    for (const team of league.tradeTeams) {
      for (const player of team.players) {
        if (player.playerId === playerId) {
          return {
            playerId: player.playerId,
            name: player.name,
            team: player.team,
            position: player.position,
            injuryStatus: player.injuryStatus,
          };
        }
      }
    }
  }
  return null;
}

export function resolvePlayerIdentity(
  dashboard: Dashboard,
  args: { playerId?: string; playerName?: string },
): { playerId: string; nameHint: string | null } | { error: string } {
  const trimmedId = args.playerId?.trim() || "";
  const needle = args.playerName ? normalizeName(args.playerName) : "";
  if (!trimmedId && !needle) {
    return { error: "Provide playerId or playerName." };
  }

  if (trimmedId) {
    const rankingHit =
      dashboard.rankings.find((row) => row.playerId === trimmedId)
      ?? dashboard.seasonLongRankings.find((row) => row.playerId === trimmedId && row.position !== "PICK");
    if (rankingHit) return { playerId: rankingHit.playerId, nameHint: rankingHit.name };
    const rosterHit = findRosterPlayer(dashboard, trimmedId);
    if (rosterHit) return { playerId: rosterHit.playerId, nameHint: rosterHit.name };
    if (dashboard.leagues.some((league) => league.rosteredPlayerIds.includes(trimmedId))) {
      return { playerId: trimmedId, nameHint: null };
    }
    return { error: "Player not found." };
  }

  const byName =
    dashboard.rankings.find((row) => normalizeName(row.name).includes(needle))
    ?? dashboard.seasonLongRankings.find(
      (row) => row.position !== "PICK" && normalizeName(row.name).includes(needle),
    );
  if (byName) return { playerId: byName.playerId, nameHint: byName.name };

  for (const league of dashboard.leagues) {
    for (const player of [...league.starters, ...league.bench]) {
      if (normalizeName(player.name).includes(needle)) {
        return { playerId: player.playerId, nameHint: player.name };
      }
    }
  }
  return { error: "Player not found." };
}

async function toolGetPlayerCard(
  ctx: ChatToolContext,
  args: { playerId?: string; playerName?: string; leagueId?: string },
) {
  const dashboard = await loadDashboard(ctx);
  const resolved = resolvePlayerIdentity(dashboard, args);
  if ("error" in resolved) return { ok: false as const, error: resolved.error };
  const playerId = resolved.playerId;

  const league =
    (args.leagueId ? findLeague(dashboard, args.leagueId) : null)
    ?? defaultToolLeague(dashboard, ctx, { preferRosterOf: playerId });

  const weekly =
    (league
      ? dashboard.rankings.find((row) => row.playerId === playerId && row.leagueId === league.id)
      : undefined)
    ?? dashboard.rankings.find((row) => row.playerId === playerId)
    ?? dashboard.weeklyChartRankings.find((row) => row.playerId === playerId)
    ?? null;
  const seasonRows = dashboard.seasonLongRankings.filter(
    (row) => row.playerId === playerId && row.position !== "PICK",
  );
  const roster = findRosterPlayer(dashboard, playerId);
  const rosterRow = league
    ? [...league.starters, ...league.bench].find((row) => row.playerId === playerId) ?? null
    : null;
  const trending = dashboard.playerTrending[playerId] ?? null;

  const position = (weekly?.position ?? seasonRows[0]?.position ?? roster?.position ?? null) as
    | "QB"
    | "RB"
    | "WR"
    | "TE"
    | "K"
    | null;
  const boomBust =
    league && position && (position === "QB" || position === "RB" || position === "WR" || position === "TE")
      ? await loadBoomBustSummary({
        leagueId: league.id,
        playerId,
        position,
        scoringSettings: league.scoringSettings,
      })
      : { status: "unavailable" as const, reason: "Boom/Bust needs a skill position and league context." };

  const news = await loadPlayerNews(
    playerId,
    Boolean(league?.seasonLongFormat.isDynasty),
  );

  return {
    ok: true as const,
    playerId,
    name: weekly?.name ?? seasonRows[0]?.name ?? roster?.name ?? resolved.nameHint ?? args.playerName ?? playerId,
    team: weekly?.team ?? seasonRows[0]?.team ?? roster?.team ?? null,
    position: weekly?.position ?? seasonRows[0]?.position ?? roster?.position ?? null,
    injuryStatus: weekly?.injuryStatus ?? roster?.injuryStatus ?? null,
    weekly: weekly
      ? {
        leagueProjection: weekly.leagueProjection,
        vegasProjection: weekly.vegasProjection,
        sleeperProjection: weekly.sleeperProjection,
        projectionSource: weekly.projectionSource,
        leagueRank: weekly.leagueRank,
        opponent: weekly.opponent,
        isBye: weekly.isBye,
        projectionRange: weekly.projectionRange ?? rosterRow?.projectionRange ?? null,
        usageProjection: rosterRow?.usageProjection ?? null,
        usageGames: rosterRow?.usageGames ?? 0,
        gameTime: weekly.gameTime ?? rosterRow?.gameTime ?? null,
      }
      : rosterRow
        ? {
          leagueProjection: rosterRow.projection,
          vegasProjection: null,
          sleeperProjection: null,
          projectionSource: rosterRow.projectionSource,
          leagueRank: rosterRow.rank,
          opponent: rosterRow.opponent,
          isBye: rosterRow.isBye,
          projectionRange: rosterRow.projectionRange ?? null,
          usageProjection: rosterRow.usageProjection ?? null,
          usageGames: rosterRow.usageGames ?? 0,
          gameTime: rosterRow.gameTime ?? null,
        }
        : null,
    seasonLongValues: seasonRows.map((row) => ({
      formatKey: row.formatKey,
      value: row.value,
      overallRank: row.overallRank,
      positionRank: row.positionRank,
      trend30Day: row.trend30Day,
    })),
    trending,
    boomBust,
    news,
    leagueId: league?.id ?? null,
  };
}

function powerAverage(rows: Dashboard["leagues"][number]["powerRankingsWeek"]) {
  if (rows.length === 0) {
    return { totalValue: null, futurePickValue: null, positionValues: null as null | Record<string, number> };
  }
  const positionKeys = ["QB", "RB", "WR", "TE", "FLEX", "K", "DEF"] as const;
  const positionValues = Object.fromEntries(
    positionKeys.map((key) => [
      key,
      rows.reduce((sum, row) => sum + row.positionValues[key], 0) / rows.length,
    ]),
  ) as Record<(typeof positionKeys)[number], number>;
  return {
    totalValue: rows.reduce((sum, row) => sum + row.totalValue, 0) / rows.length,
    futurePickValue: rows.reduce((sum, row) => sum + row.futurePickValue, 0) / rows.length,
    positionValues,
  };
}

async function toolGetPowerRankings(
  ctx: ChatToolContext,
  args: { leagueId: string; horizon?: "week" | "season_long" | "dynasty" },
) {
  const dashboard = await loadDashboard(ctx);
  const league = findLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };
  const horizon = args.horizon ?? "week";
  const rows =
    horizon === "week"
      ? league.powerRankingsWeek
      : horizon === "dynasty"
        ? league.powerRankingsDynasty
        : league.powerRankingsSeasonLong;
  if (rows.length === 0) {
    return {
      ok: true as const,
      leagueId: league.id,
      name: league.name,
      horizon,
      teams: [],
      leagueAverage: null,
      standings: league.standings ?? [],
      playoffs: league.playoffs ?? null,
      note: "No power rankings available for this horizon.",
    };
  }
  return {
    ok: true as const,
    leagueId: league.id,
    name: league.name,
    horizon,
    teams: [...rows]
      .sort((a, b) => a.rank - b.rank)
      .map((row) => ({
        rank: row.rank,
        teamName: row.teamName,
        record: row.record,
        totalValue: row.totalValue,
        futurePickValue: row.futurePickValue,
        positionValues: row.positionValues,
        isUser: row.isUser,
      })),
    leagueAverage: powerAverage(rows),
    // The actual league table (record + points), distinct from value-based power rankings.
    standings: league.standings ?? [],
    playoffs: league.playoffs ?? null,
  };
}

function summarizeTradeTeam(team: HistoricalTrades["trades"][number]["teams"][number]) {
  return {
    teamName: team.teamName,
    isUserTeam: team.isUserTeam,
    players: team.assets.players.map((player) => ({
      name: player.name,
      position: player.position,
    })),
    picks: team.assets.picks.map((pick) => ({
      description: pick.description,
      season: pick.season,
      round: pick.round,
    })),
    faabReceived: team.assets.faabReceived,
  };
}

async function toolGetTradeHistory(
  ctx: ChatToolContext,
  args: { leagueId: string; season?: number; limit?: number },
) {
  const dashboard = await loadDashboard(ctx);
  if (!findLeague(dashboard, args.leagueId)) {
    return { ok: false as const, error: "League not found for this user." };
  }
  const limit = Math.min(40, Math.max(1, Math.floor(args.limit ?? 15)));
  const history = await loadHistoricalTrades(args.leagueId, false, ctx.sleeperUserId, args.season);
  return {
    ok: true as const,
    leagueId: args.leagueId,
    seasons: history.seasons,
    asOf: history.asOf,
    trades: history.trades.slice(0, limit).map((trade) => ({
      id: trade.id,
      season: trade.season,
      week: trade.week,
      createdAt: trade.createdAt,
      teams: trade.teams.map(summarizeTradeTeam),
    })),
    sourceErrors: history.sourceErrors,
  };
}

/**
 * What this league has actually paid in past trades. Chat scoring grades on
 * fixed value bands; this gives the model the league's real market to sanity-
 * check whether a deal like this has been accepted before. Empty when the
 * history can't be loaded — same source as get_trade_history.
 */
export async function loadTradeMarketContext(
  ctx: ChatToolContext,
  leagueId: string,
  positions: readonly string[],
  limit = 8,
): Promise<{
  tradeCount: number;
  seasons: number[];
  trades: Array<{
    id: string;
    season: number;
    week: number;
    createdAt: string;
    teams: Array<ReturnType<typeof summarizeTradeTeam>>;
  }>;
} | null> {
  try {
    const history = await loadHistoricalTrades(leagueId, false, ctx.sleeperUserId);
    const involved = new Set(positions);
    const sorted = history.trades
      .slice()
      .sort((a, b) => b.season - a.season || b.week - a.week || b.createdAt.localeCompare(a.createdAt));
    const relevant = involved.size
      ? sorted.filter((trade) =>
        trade.teams.some((team) =>
          team.assets.players.some((player) => involved.has(player.position))),
      )
      : sorted;
    const pool = relevant.length > 0 ? relevant : sorted;
    return {
      tradeCount: history.trades.length,
      seasons: history.seasons,
      trades: pool.slice(0, limit).map((trade) => ({
        id: trade.id,
        season: trade.season,
        week: trade.week,
        createdAt: trade.createdAt,
        teams: trade.teams.map(summarizeTradeTeam),
      })),
    };
  } catch {
    return null;
  }
}

async function resolveTradeAssets(
  dashboard: Dashboard,
  leagueId: string,
  playerIds: string[],
) {
  const assets = leagueAssets(dashboard, leagueId);
  const byId = new Map(assets.map((row) => [row.playerId, row]));
  const league = findLeague(dashboard, leagueId);
  const ownedPicks = league?.tradeTeams.flatMap((team) => team.ownedPicks) ?? [];
  for (const pick of ownedPicks) byId.set(pick.playerId, pick);

  const resolved: Array<{ playerId: string; name: string; position: string; value: number }> = [];
  const missing: string[] = [];
  for (const id of playerIds) {
    const hit = byId.get(id);
    if (!hit) {
      missing.push(id);
      continue;
    }
    resolved.push({
      playerId: hit.playerId,
      name: hit.name,
      position: hit.position,
      value: hit.value,
    });
  }
  return { resolved, missing };
}

async function toolEvaluateTrade(
  ctx: ChatToolContext,
  args: { leagueId: string; givePlayerIds: string[]; getPlayerIds: string[] },
) {
  const dashboard = await loadDashboard(ctx);
  const league = findLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };

  const give = await resolveTradeAssets(dashboard, args.leagueId, args.givePlayerIds);
  const get = await resolveTradeAssets(dashboard, args.leagueId, args.getPlayerIds);
  if (give.missing.length || get.missing.length) {
    return {
      ok: false as const,
      error: "Some assets were not found in this league's value board.",
      missing: [...give.missing, ...get.missing],
    };
  }
  if (give.resolved.length === 0 || get.resolved.length === 0) {
    return { ok: false as const, error: "Both sides need at least one valued asset." };
  }

  const slots = league.tradeStarterSlots.length > 0
    ? league.tradeStarterSlots
    : league.starters.map((p) => p.lineupSlot ?? p.position);
  const giveIds = new Set(args.givePlayerIds);
  const projectionById = new Map(
    dashboard.rankings
      .filter((row) => row.leagueId === league.id)
      .map((row) => [row.playerId, row.leagueProjection]),
  );
  for (const player of [...league.starters, ...league.bench]) {
    if (!projectionById.has(player.playerId)) projectionById.set(player.playerId, player.projection);
  }
  const myPlayers = [...league.starters, ...league.bench].map((p) => ({
    playerId: p.playerId,
    name: p.name,
    position: p.position,
    team: p.team,
    injuryStatus: p.injuryStatus,
    lineupSlot: p.lineupSlot,
    isStarter: p.isStarter,
    projection: p.projection ?? projectionById.get(p.playerId) ?? null,
    actual: p.actual,
  }));
  const incoming = get.resolved.map((asset) => ({
    playerId: asset.playerId,
    name: asset.name,
    position: asset.position,
    team: null,
    injuryStatus: null,
    lineupSlot: null as string | null,
    isStarter: false,
    projection: projectionById.get(asset.playerId) ?? null,
    actual: null as number | null,
  }));
  const lineup = tradeLineupBeforeAfter({
    roster: myPlayers,
    slots,
    giveIds,
    incoming,
  });
  const afterPlayers = [
    ...myPlayers.filter((p) => !giveIds.has(p.playerId)),
    ...incoming,
  ];

  const seasonLongAssets = leagueSeasonLongAssets(dashboard, league.id);
  const dynastyAssets = league.seasonLongFormat.isDynasty
    ? leagueAssets(dashboard, league.id)
    : [];
  const seasonLongValue = new Map(seasonLongAssets.map((row) => [row.playerId, row.value]));
  const dynastyValue = new Map(dynastyAssets.map((row) => [row.playerId, row.value]));

  // Partner utility: when every incoming asset sits on one other roster, grade
  // the same before/after effects for them — a deal that hurts both teams is
  // different from one where only the model's owner loses.
  const getIds = new Set(args.getPlayerIds);
  const partner = league.tradeTeams.find(
    (team) => !team.isUser && team.players.length > 0
      && args.getPlayerIds.every((id) => team.players.some((p) => p.playerId === id)),
  ) ?? null;
  let partnerUtility: {
    teamName: string;
    lineupPointsBefore: number;
    lineupPointsAfter: number;
    starterValueBefore: number;
    starterValueAfter: number;
  } | null = null;
  if (partner) {
    const partnerPlayers = partner.players.map((p) => ({
      playerId: p.playerId,
      name: p.name,
      position: p.position,
      team: p.team,
      injuryStatus: p.injuryStatus,
      lineupSlot: p.lineupSlot,
      isStarter: p.isStarter,
      projection: p.projection ?? projectionById.get(p.playerId) ?? null,
      actual: p.actual,
    }));
    const partnerIncoming = give.resolved.map((asset) => ({
      playerId: asset.playerId,
      name: asset.name,
      position: asset.position,
      team: null,
      injuryStatus: null,
      lineupSlot: null as string | null,
      isStarter: false,
      projection: projectionById.get(asset.playerId) ?? null,
      actual: null as number | null,
    }));
    const partnerLineup = tradeLineupBeforeAfter({
      roster: partnerPlayers,
      slots,
      giveIds: getIds,
      incoming: partnerIncoming,
    });
    const partnerAfterPlayers = [
      ...partnerPlayers.filter((p) => !getIds.has(p.playerId)),
      ...partnerIncoming,
    ];
    partnerUtility = {
      teamName: partner.teamName,
      lineupPointsBefore: partnerLineup.before,
      lineupPointsAfter: partnerLineup.after,
      starterValueBefore: Math.max(1, optimizeValueTradeRoster(partnerPlayers, slots, seasonLongValue).score),
      starterValueAfter: optimizeValueTradeRoster(partnerAfterPlayers, slots, seasonLongValue).score,
    };
  }
  const toWindowAssets = (
    rows: typeof give.resolved,
    valueMap: Map<string, number>,
    /** When false, missing twin-board rows (picks, deep players) are 0 — never dynasty values. */
    fallbackToBoard: boolean,
  ) => rows.map((row) => ({
    playerId: row.playerId,
    name: row.name,
    position: row.position,
    value: valueMap.get(row.playerId) ?? (fallbackToBoard ? row.value : 0),
  }));
  const windowSide = (valueMap: Map<string, number>, fallbackToBoard: boolean) => {
    const giveRows = toWindowAssets(give.resolved, valueMap, fallbackToBoard);
    const getRows = toWindowAssets(get.resolved, valueMap, fallbackToBoard);
    const giveTotal = giveRows.reduce((sum, row) => sum + row.value, 0);
    const getTotal = getRows.reduce((sum, row) => sum + row.value, 0);
    const adjustment = waiverAdjustments(giveRows, getRows);
    // Spec: StarterValue fills slots by value (not Week N projections).
    const valueBefore = optimizeValueTradeRoster(myPlayers, slots, valueMap);
    const valueAfter = optimizeValueTradeRoster(afterPlayers, slots, valueMap);
    return {
      giveRows,
      getRows,
      giveTotal,
      getTotal,
      adjustment,
      giveAdjusted: giveTotal + adjustment.give,
      getAdjusted: getTotal + adjustment.get,
      starterBefore: Math.max(1, valueBefore.score),
      starterAfter: valueAfter.score,
    };
  };
  // Season Long in dynasty leagues must not fall back to dynasty board values.
  const seasonLongSide = windowSide(seasonLongValue, !league.seasonLongFormat.isDynasty);
  const dynastySide = league.seasonLongFormat.isDynasty ? windowSide(dynastyValue, true) : null;

  // Display totals use Season Long (redraft twin) values.
  const giveTotal = seasonLongSide.giveTotal;
  const getTotal = seasonLongSide.getTotal;
  const adjustment = seasonLongSide.adjustment;
  const giveAdjusted = seasonLongSide.giveAdjusted;
  const getAdjusted = seasonLongSide.getAdjusted;
  const margin = getAdjusted - giveAdjusted;

  const power = league.powerRankingsSeasonLong.length > 0
    ? league.powerRankingsSeasonLong
    : league.powerRankingsWeek;
  const myPower = power.find((row) => row.isUser);
  const myRankBefore = myPower?.rank ?? 1;
  const myRankAfter = margin >= 0 ? Math.max(1, myRankBefore - 1) : myRankBefore + 1;
  const weights = await loadActiveScoringWeights();
  // Weakest against the league average at each position: raw totals would always call tight end the hole.
  const weakPos = myPower ? positionsByNeed(myPower, power)[0] ?? null : null;
  const fillsHole = weakPos != null
    && get.resolved.some((asset) => asset.position === weakPos);

  const move = scoreTrade({
    week: {
      yourLineupBefore: lineup.before,
      yourLineupAfter: lineup.after,
      ...(partnerUtility
        ? {
          partnerLineupBefore: partnerUtility.lineupPointsBefore,
          partnerLineupAfter: partnerUtility.lineupPointsAfter,
        }
        : {}),
    },
    seasonLong: {
      give: seasonLongSide.giveRows,
      get: seasonLongSide.getRows,
      yourStarterValueBefore: seasonLongSide.starterBefore,
      yourStarterValueAfter: seasonLongSide.starterAfter,
      yourPowerRankBefore: myRankBefore,
      yourPowerRankAfter: myRankAfter,
      fillsHole,
    },
    dynasty: dynastySide
      ? {
        give: dynastySide.giveRows,
        get: dynastySide.getRows,
        yourStarterValueBefore: dynastySide.starterBefore,
        yourStarterValueAfter: dynastySide.starterAfter,
        yourPowerRankBefore: myRankBefore,
        yourPowerRankAfter: (dynastySide.getAdjusted - dynastySide.giveAdjusted) >= 0
          ? Math.max(1, myRankBefore - 1)
          : myRankBefore + 1,
        fillsHole,
      }
      : undefined,
    isDynasty: league.seasonLongFormat.isDynasty,
    weights,
  });

  // Rest-of-season lineup points for both sides over the weeks where every
  // player on either roster has projection coverage: weeks that failed to
  // load and weeks where any rostered player has no row (and no schedule bye)
  // are excluded from both sides and disclosed, so missing data cannot
  // manufacture a gain.
  // Descriptive injury exposure rides along — current
  // designations only, never a future-injury probability. Best-effort: a load
  // failure leaves restOfSeason null rather than blocking the eval.
  type RosDelta = {
    pointsDelta: number;
    coveredWeeks: number[];
    missingWeeks: number[];
    unknownPlayerWeeks: { week: number; players: string[] }[];
    asOf: string | null;
    partial: boolean;
  };
  let yourRos: RosDelta | null = null;
  let partnerRos: RosDelta | null = null;
  let injuryExposure: { designatedPlayers: string[]; designatedProjectedShare: number | null; absentPlayers: string[]; partialPlayers: string[] } | null = null;
  try {
    const ros = chatRosBudgetAllows(ctx)
      ? await loadRosContext(dashboard.season, dashboard.week + 1, regularSeasonEndWeek(league), undefined, chatRosYieldAtMs(ctx))
      : null;
    if (ros && ros.coveredWeeks.length > 0) {
      const byeWeeks = new Map(Object.entries(dashboard.byeWeeks ?? {}));
      const statusById = new Map(
        [...league.starters, ...league.bench, ...league.tradeTeams.flatMap((t) => t.players)]
          .map((p) => [p.playerId, p.injuryStatus] as const),
      );
      // Team lookup spans every roster in the league, not just the two sides:
      // an incoming player whose team is missing here turns his known bye into
      // an excluded unknown week, and multi-roster deals have no single partner.
      const rosTeamById = new Map(
        [...myPlayers, ...league.tradeTeams.flatMap((team) => team.players)].map((p) => [p.playerId, p.team ?? ""] as const),
      );
      const own = rosLineupDelta({
        before: myPlayers,
        after: afterPlayers,
        slots,
        league,
        ros,
        byeWeeks,
        teamById: rosTeamById,
        nameById: new Map(myPlayers.map((p) => [p.playerId, p.name])),
      });
      yourRos = {
        pointsDelta: own.totalDelta,
        coveredWeeks: ros.coveredWeeks,
        missingWeeks: ros.missingWeeks,
        unknownPlayerWeeks: own.unknownPlayerWeeks,
        asOf: ros.asOf,
        partial: ros.missingWeeks.length > 0 || own.unknownPlayerWeeks.length > 0,
      };
      if (partner) {
        const partnerBefore = partner.players.map((p) => ({ playerId: p.playerId, position: p.position, team: p.team }));
        const partnerAfter = [
          ...partnerBefore.filter((p) => !getIds.has(p.playerId)),
          ...give.resolved.map((a) => ({ playerId: a.playerId, position: a.position, team: null })),
        ];
        const theirs = rosLineupDelta({ before: partnerBefore, after: partnerAfter, slots, league, ros, byeWeeks, teamById: rosTeamById });
        partnerRos = {
          pointsDelta: theirs.totalDelta,
          coveredWeeks: ros.coveredWeeks,
          missingWeeks: ros.missingWeeks,
          unknownPlayerWeeks: theirs.unknownPlayerWeeks,
          asOf: ros.asOf,
          partial: ros.missingWeeks.length > 0 || theirs.unknownPlayerWeeks.length > 0,
        };
      }
      injuryExposure = injuryExposureFacts({
        roster: myPlayers.map((p) => ({ playerId: p.playerId, name: p.name, position: p.position, team: p.team, injuryStatus: p.injuryStatus })),
        involved: [...give.resolved, ...get.resolved].map((a) => ({
          playerId: a.playerId,
          name: a.name,
          position: a.position,
          injuryStatus: statusById.get(a.playerId) ?? null,
        })),
        ros,
        league,
        isDesignated: (status) => status != null && status !== "",
        byeWeeks,
        teamById: rosTeamById,
      });
    }
  } catch (error) {
    console.error("[evaluate_trade] ROS evidence failed", error instanceof Error ? error.message : error);
  }

  // Primary follows the chat scoring window (default Week N).
  const windowKey: "week" | "season_long" | "dynasty" =
    ctx.scoringWindow === "week"
      ? "week"
      : ctx.scoringWindow === "dynasty" && move.dynasty
        ? "dynasty"
        : "season_long";
  const primary =
    windowKey === "week"
      ? move.week
      : windowKey === "dynasty" && move.dynasty
        ? move.dynasty
        : move.seasonLong;

  return {
    ok: true as const,
    leagueId: league.id,
    formatKey: league.seasonLongFormat.key,
    scoringWindow: windowKey,
    note: "Labels and scores are deterministic; do not re-rank. The payload carries the values and margins behind the verdict and no written reasons: compose the explanation yourself and name the deciding factor. marketContext lists this league's past trades involving the same positions — say whether a deal like this has been accepted here when it is non-null. utility separates market fairness (value z) from yourUtilityDelta (your lineup/starter-value/power-rank change) and partnerUtilityDelta (the other roster's change, null when incoming assets span multiple teams). utility.*.restOfSeason is the lineup-points change summed over weeks with full projection coverage for the traded players — partial:true means some weeks are not counted: missingWeeks names weeks with no data at all, unknownPlayerWeeks names weeks where a player on either roster has no projection and was not on a schedule bye. A null restOfSeason means 'no projection coverage', not zero. Optimized ROS comparisons cover only QB, RB, WR, TE, K and DEF: positions the lineup optimizer never starts (such as individual defensive players) are excluded from the comparison entirely, not treated as unknown. injuryExposure lists current designations and the share of remaining projected points they carry; it is descriptive, not a risk score: absentPlayers names players with no usable projection in any covered week, partialPlayers names players missing a covered non-bye week (their share of the total is understated for those weeks).",
    freshness: await moveFreshness(dashboard),
    marketContext: await loadTradeMarketContext(ctx, league.id, [
      ...give.resolved.map((row) => row.position),
      ...get.resolved.map((row) => row.position),
    ]),
    give: give.resolved,
    get: get.resolved,
    giveTotal,
    getTotal,
    waiverAdjustment: adjustment,
    giveAdjustedTotal: giveAdjusted,
    getAdjustedTotal: getAdjusted,
    margin,
    verdicts: {
      week: moveVerdict(move.week),
      seasonLong: moveVerdict(move.seasonLong),
      ...(move.dynasty ? { dynasty: moveVerdict(move.dynasty) } : {}),
    },
    fairness: move.fairness ?? null,
    // Three separate answers: is the deal market-fair, what does it do to your
    // roster, and (when every incoming asset sits on one partner) what does it
    // do to theirs. partnerUtilityDelta is null when the get side spans
    // multiple rosters or free agents.
    utility: {
      marketFairness: move.fairness ?? null,
      yourUtilityDelta: {
        weekLineupPoints: lineup.after - lineup.before,
        starterValue: seasonLongSide.starterAfter - seasonLongSide.starterBefore,
        powerRank: myRankAfter - myRankBefore,
        ...(dynastySide
          ? { dynastyStarterValue: dynastySide.starterAfter - dynastySide.starterBefore }
          : {}),
        restOfSeason: yourRos,
      },
      partnerUtilityDelta: partnerUtility
        ? {
          teamName: partnerUtility.teamName,
          weekLineupPoints: partnerUtility.lineupPointsAfter - partnerUtility.lineupPointsBefore,
          starterValue: partnerUtility.starterValueAfter - partnerUtility.starterValueBefore,
          restOfSeason: partnerRos,
        }
        : null,
    },
    // Descriptive injury exposure (current designations + share of remaining
    // projected points they carry; players absent from every future
    // projection are named, not dropped). Not a risk score.
    injuryExposure,
    // The raw roster effects the labels are computed from: a value gap
    // alone does not explain a trade verdict when starter value or power
    // rank moves the other way.
    rosterImpact: {
      week: { lineupPointsBefore: lineup.before, lineupPointsAfter: lineup.after },
      seasonLong: {
        starterValueBefore: seasonLongSide.starterBefore,
        starterValueAfter: seasonLongSide.starterAfter,
        powerRankBefore: myRankBefore,
        powerRankAfter: myRankAfter,
        fillsHole,
      },
      ...(dynastySide
        ? {
          dynasty: {
            starterValueBefore: dynastySide.starterBefore,
            starterValueAfter: dynastySide.starterAfter,
            powerRankBefore: myRankBefore,
            powerRankAfter: (dynastySide.getAdjusted - dynastySide.giveAdjusted) >= 0
              ? Math.max(1, myRankBefore - 1)
              : myRankBefore + 1,
            fillsHole,
          },
        }
        : {}),
    },
    primaryLabel: primary.label,
    primaryScore: primary.score,
    unsupportedSettings: league.tradeValuation.unsupportedSettings,
  };
}

async function toolGetWeekMatchup(ctx: ChatToolContext, args: { leagueId: string }) {
  const dashboard = await loadDashboard(ctx);
  const league = findLeague(dashboard, args.leagueId);
  if (!league) return { ok: false as const, error: "League not found for this user." };
  const valueById = new Map(leagueAssets(dashboard, league.id).map((row) => [row.playerId, row.value]));
  const opponentRosterId = weeklyOpponentRosterId(league.opponentTeam?.name, league.standings ?? [], league.opponentTeam?.rosterId);
  // The same model the Matchup screen uses: current lineups, live-aware, with position-based spread.
  const myOutlook = teamOutlook(league.starters);
  const theirOutlook = league.opponentTeam ? teamOutlook(league.opponentTeam.starters) : null;
  const round1 = (value: number) => Math.round(value * 10) / 10;
  const winChance = myOutlook && theirOutlook
    ? {
      you: winPercent(winProbability(myOutlook, theirOutlook)),
      opponent: winPercent(winProbability(theirOutlook, myOutlook)),
      yourRange: { low: round1(myOutlook.low), high: round1(myOutlook.high) },
      opponentRange: { low: round1(theirOutlook.low), high: round1(theirOutlook.high) },
      basis: "Current lineups. Finished games count actual points, live games blend actual with projection, unplayed games use the app's projection. Ranges are the middle 80% of outcomes.",
    }
    : null;
  return {
    ok: true as const,
    season: dashboard.season,
    week: dashboard.week,
    leagueId: league.id,
    name: league.name,
    record: league.record,
    standing: standingFor(league, (row) => row.isUser),
    teamProjection: league.teamProjection,
    teamActual: league.teamActual,
    winChance,
    suggestion: league.suggestion,
    starters: league.starters.map((player) => ({ ...rosterPlayerSummary(player, valueById), game: gameLineForTeam(dashboard, player.team) })),
    bench: league.bench.map((player) => ({ ...rosterPlayerSummary(player, valueById), game: gameLineForTeam(dashboard, player.team) })),
    opponent: league.opponentTeam
      ? {
        name: league.opponentTeam.name,
        standing: standingFor(league, (row) => row.rosterId === opponentRosterId),
        teamProjection: league.opponentTeam.teamProjection,
        teamActual: league.opponentTeam.teamActual,
        starters: league.opponentTeam.starters.map((player) => ({
          playerId: player.playerId,
          name: player.name,
          position: player.position,
          projection: player.projection,
          actual: player.actual,
          game: gameLineForTeam(dashboard, player.team),
        })),
      }
      : null,
    gameLineNote: "game: this week's line for the player's NFL team. spread < 0 means favored; impliedPoints is what the line expects that team to score.",
  };
}

const emptyArgsSchema = z.object({ leagueId: z.string().min(1).optional() }).strict();
const playerCardSchema = z
  .object({
    playerId: z.string().min(1).max(80).optional(),
    playerName: z.string().min(1).max(120).optional(),
    leagueId: z.string().min(1).max(80).optional(),
  })
  .strict();
const powerSchema = z
  .object({
    leagueId: z.string().min(1).max(80),
    horizon: z.enum(["week", "season_long", "dynasty"]).optional(),
  })
  .strict();
const tradeHistorySchema = z
  .object({
    leagueId: z.string().min(1).max(80),
    season: z.number().int().positive().optional(),
    limit: z.number().int().positive().max(40).optional(),
  })
  .strict();
const evaluateTradeSchema = z
  .object({
    leagueId: z.string().min(1).max(80),
    givePlayerIds: z.array(z.string().min(1).max(80)).min(1).max(20),
    getPlayerIds: z.array(z.string().min(1).max(80)).min(1).max(20),
  })
  .strict();
const weekMatchupSchema = z.object({ leagueId: z.string().min(1).max(80) }).strict();

export async function dispatchChatTool(
  name: string,
  rawArgs: unknown,
  ctx: ChatToolContext,
): Promise<unknown> {
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};
  switch (name) {
    case "get_my_leagues": {
      const parsed = emptyArgsSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetMyLeagues(ctx, parsed.data);
    }
    case "get_player_card": {
      const parsed = playerCardSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetPlayerCard(ctx, parsed.data);
    }
    case "get_power_rankings": {
      const parsed = powerSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetPowerRankings(ctx, parsed.data);
    }
    case "get_trade_history": {
      const parsed = tradeHistorySchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetTradeHistory(ctx, parsed.data);
    }
    case "evaluate_trade": {
      const parsed = evaluateTradeSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolEvaluateTrade(ctx, parsed.data);
    }
    case "get_week_matchup": {
      const parsed = weekMatchupSchema.safeParse(args);
      if (!parsed.success) return { ok: false, error: "Invalid arguments.", issues: parsed.error.issues };
      return toolGetWeekMatchup(ctx, parsed.data);
    }
    default: {
      const preference = await dispatchPreferenceChatTool(name, args, ctx.userId);
      if (preference !== null) return preference;
      const extended = await dispatchExtendedChatTool(name, args, ctx);
      if (extended !== null) return extended;
      const leagueTool = await dispatchLeagueChatTool(name, args, ctx);
      if (leagueTool !== null) return leagueTool;
      return { ok: false, error: `Unknown tool: ${name}` };
    }
  }
}

export function parseToolCallArguments(raw: string | undefined): unknown {
  if (!raw || !raw.trim()) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return { __parseError: "Tool arguments were not valid JSON.", raw };
  }
  }
