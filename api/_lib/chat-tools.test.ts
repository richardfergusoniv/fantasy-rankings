import { describe, expect, it, vi } from "vitest";
import type { Dashboard } from "./dashboard-schemas.js";
import {
  chatRosBudgetAllows,
  chatRosYieldAtMs,
  defaultToolLeague,
  dispatchChatTool,
  gameLineForTeam,
  loadBoomBustSummary,
  opponentDefenseSos,
  parseToolCallArguments,
  waiverAdjustments,
  type ChatToolContext,
} from "./chat-tools.js";
import { loadSleeperPlayerWeeklySeason } from "./sleeper.js";

vi.mock("./db.js", () => ({ db: {}, schema: {} }));
vi.mock("./trades.js", () => ({
  loadHistoricalTrades: vi.fn(async () => ({
    trades: [],
    seasons: [2026],
    asOf: new Date().toISOString(),
    isStale: false,
    sourceErrors: [],
  })),
}));
vi.mock("./prop-line-week.js", () => ({
  loadPropLineWeek: vi.fn(async () => ({
    season: 2026,
    week: 7,
    pulledAt: "2026-10-24T18:00:00.000Z",
    sleeperPulledAt: null,
    lines: [],
  })),
}));
vi.mock("./sleeper.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sleeper.js")>();
  return {
    ...actual,
    loadSleeperPlayerWeeklySeason: vi.fn(async () => []),
  };
});

function baseDashboard(overrides: Partial<Dashboard> = {}): Dashboard {
  return {
    status: "ok",
    season: 2026,
    week: 7,
    asOf: new Date().toISOString(),
    rankingsAsOf: null,
    fantasyCalcAsOf: null,
    playerTrending: {},
    playerInsights: {
      depth: {},
      depthAsOf: null,
      depthPrevious: {},
    },
    leagues: [
      {
        id: "lg1",
        name: "Test League",
        scoringLabel: "PPR",
        scoringSettings: { rec: 1 },
        rankingField: "ppr",
        record: { wins: 4, losses: 2, ties: 0 },
        teamActual: null,
        teamProjection: 120.5,
        starters: [
          {
            playerId: "p1",
            name: "Alpha Receiver",
            team: "KC",
            position: "WR",
            lineupSlot: "WR",
            isStarter: true,
            rank: 1,
            projection: 18.2,
            projectionSource: "vegas",
            actual: null,
            gamePhase: "pregame",
            gameTime: null,
            gamePeriod: null,
            gameClockSeconds: null,
            opponent: "LV",
            isAway: false,
            isBye: false,
            injuryStatus: null,
            defenseComponents: null,
            projectionComponents: null,
          },
        ],
        bench: [],
        opponentTeam: {
          name: "Rival",
          teamActual: null,
          teamProjection: 110,
          starters: [],
          bench: [],
        },
        suggestion: null,
        rosteredPlayerIds: ["p1", "p2"],
        rosterAssignments: [],
        rankingPositions: ["QB", "RB", "WR", "TE"],
        showSuperFilter: false,
        seasonLongFormat: {
          key: "dynasty-1qb-12t-1ppr",
          isDynasty: true,
          numQbs: 1,
          numTeams: 12,
          ppr: 1,
          label: "Dynasty 1QB",
        },
        tradeValuation: {
          unsupportedSettings: [],
          projectionAsOf: null,
          optimizerVersion: "lineup-dp-v1",
        },
        tradeTeams: [
          {
            rosterId: 1,
            ownerId: "sleeper-1",
            teamName: "My Team",
            isUser: true,
            players: [],
            ownedPicks: [
              {
                formatKey: "dynasty-1qb-12t-1ppr",
                playerId: "pick:2027:1:1",
                name: "2027 1st",
                team: null,
                position: "PICK",
                overallRank: 50,
                positionRank: 5,
                value: 4000,
                trend30Day: null,
                isRookie: false,
              },
            ],
            record: { wins: 4, losses: 2, ties: 0 },
          },
          {
            rosterId: 2,
            ownerId: "sleeper-2",
            teamName: "Rival",
            isUser: false,
            players: [
              {
                playerId: "p2",
                name: "Beta Runner",
                team: "BUF",
                position: "RB",
                lineupSlot: "RB",
                isStarter: true,
                rank: 5,
                projection: 14.0,
                projectionSource: "vegas",
                actual: null,
                gamePhase: "pregame",
                gameTime: null,
                opponent: "MIA",
                isAway: true,
                isBye: false,
                injuryStatus: null,
                defenseComponents: null,
                projectionComponents: null,
              },
            ],
            ownedPicks: [],
            record: { wins: 3, losses: 3, ties: 0 },
          },
        ],
        tradeWaiverPool: [],
        tradeStarterSlots: ["QB", "RB", "WR", "TE", "FLEX"],
        powerRankingsWeek: [
          {
            rosterId: 1,
            teamName: "My Team",
            record: { wins: 4, losses: 2, ties: 0 },
            rank: 1,
            totalValue: 100,
            futurePickValue: 0,
            positionValues: { QB: 20, RB: 25, WR: 30, TE: 15, FLEX: 10, K: 0, DEF: 0 },
            isUser: true,
          },
          {
            rosterId: 2,
            teamName: "Rival",
            record: { wins: 3, losses: 3, ties: 0 },
            rank: 2,
            totalValue: 80,
            futurePickValue: 0,
            positionValues: { QB: 18, RB: 20, WR: 22, TE: 12, FLEX: 8, K: 0, DEF: 0 },
            isUser: false,
          },
        ],
        powerRankingsSeasonLong: [],
        standings: [],
        playoffs: { teams: null, weekStart: null },
        waivers: null,
        rosterLimits: null,
        powerRankingsDynasty: [
          {
            rosterId: 1,
            teamName: "My Team",
            record: { wins: 4, losses: 2, ties: 0 },
            rank: 2,
            totalValue: 20_000,
            futurePickValue: 4_000,
            positionValues: { QB: 3000, RB: 5000, WR: 6000, TE: 2000, FLEX: 0, K: 0, DEF: 0 },
            isUser: true,
          },
          {
            rosterId: 2,
            teamName: "Rival",
            record: { wins: 3, losses: 3, ties: 0 },
            rank: 1,
            totalValue: 22_000,
            futurePickValue: 2_000,
            positionValues: { QB: 3500, RB: 5500, WR: 7000, TE: 2000, FLEX: 0, K: 0, DEF: 0 },
            isUser: false,
          },
        ],
      },
    ],
    rankings: [
      {
        leagueId: "lg1",
        playerId: "p1",
        name: "Alpha Receiver",
        team: "KC",
        opponent: "LV",
        isAway: false,
        isBye: false,
        position: "WR",
        pprRank: 1,
        halfPprRank: 1,
        leagueRank: 1,
        ppr: 18.2,
        halfPpr: 14.1,
        standard: 10,
        leagueProjection: 18.2,
        vegasProjection: 17.5,
        sleeperProjection: 16,
        projectionSource: "vegas",
        projectionComponents: null,
        injuryStatus: null,
        gameTime: null,
        actual: null,
        gamePhase: null,
      },
    ],
    weeklyChartRankings: [],
    seasonLongRankings: [
      {
        formatKey: "dynasty-1qb-12t-1ppr",
        playerId: "p1",
        name: "Alpha Receiver",
        team: "KC",
        position: "WR",
        overallRank: 12,
        positionRank: 5,
        value: 8_000,
        trend30Day: 200,
        isRookie: false,
      },
      {
        formatKey: "dynasty-1qb-12t-1ppr",
        playerId: "p2",
        name: "Beta Back",
        team: "SF",
        position: "RB",
        overallRank: 20,
        positionRank: 8,
        value: 6_000,
        trend30Day: -100,
        isRookie: false,
      },
      // Redraft twin for Season Long window (never fall back to dynasty board).
      {
        formatKey: "redraft-1qb-12t-1ppr",
        playerId: "p1",
        name: "Alpha Receiver",
        team: "KC",
        position: "WR",
        overallRank: 10,
        positionRank: 4,
        value: 8_000,
        trend30Day: 100,
        isRookie: false,
      },
      {
        formatKey: "redraft-1qb-12t-1ppr",
        playerId: "p2",
        name: "Beta Back",
        team: "SF",
        position: "RB",
        overallRank: 18,
        positionRank: 7,
        value: 6_000,
        trend30Day: -50,
        isRookie: false,
      },
    ],
    defenses: [],
    analytics: {
      asOf: null,
      throughWeek: null,
      sourceUrl: "",
      entities: [],
      teamUsage: [],
      teamRecords: [],
    },
    gameLines: [],
    strengthOfSchedule: [],
    sourceErrors: [],
    ...overrides,
  };
}

function ctxWithDashboard(dashboard: Dashboard): ChatToolContext {
  return {
    userId: "user-1",
    sleeperUserId: "sleeper-1",
    dashboardPromise: Promise.resolve(dashboard),
  };
}

describe("parseToolCallArguments", () => {
  it("parses JSON and falls back on bad input", () => {
    expect(parseToolCallArguments('{"leagueId":"lg1"}')).toEqual({ leagueId: "lg1" });
    expect(parseToolCallArguments(undefined)).toEqual({});
    expect(parseToolCallArguments("{nope")).toMatchObject({ __parseError: expect.any(String) });
  });
});

describe("waiverAdjustments", () => {
  it("credits the side sending fewer pieces", () => {
    expect(waiverAdjustments([{ value: 8000 }], [{ value: 3000 }, { value: 2500 }])).toEqual({
      give: 753,
      get: 0,
    });
    expect(waiverAdjustments([{ value: 1000 }, { value: 1000 }], [{ value: 2000 }])).toEqual({
      give: 0,
      get: 698,
    });
    expect(waiverAdjustments([{ value: 1 }], [{ value: 1 }])).toEqual({ give: 0, get: 0 });
  });
});

describe("dispatchChatTool", () => {
  it("rejects unknown tools", async () => {
    const result = await dispatchChatTool("nope", {}, ctxWithDashboard(baseDashboard()));
    expect(result).toEqual({ ok: false, error: "Unknown tool: nope" });
  });

  it("returns leagues and roster values from the dashboard cache", async () => {
    const result = await dispatchChatTool("get_my_leagues", {}, ctxWithDashboard(baseDashboard())) as {
      ok: boolean;
      leagues: Array<{ leagueId: string; roster: Array<{ playerId: string; value: number | null }> }>;
    };
    expect(result.ok).toBe(true);
    expect(result.leagues[0]?.leagueId).toBe("lg1");
    expect(result.leagues[0]?.roster[0]).toMatchObject({ playerId: "p1", value: 8000 });
  });

  it("returns power rankings with a league average", async () => {
    const result = await dispatchChatTool(
      "get_power_rankings",
      { leagueId: "lg1", horizon: "week" },
      ctxWithDashboard(baseDashboard()),
    ) as {
      ok: boolean;
      teams: Array<{ rank: number }>;
      leagueAverage: { totalValue: number };
    };
    expect(result.ok).toBe(true);
    expect(result.teams).toHaveLength(2);
    expect(result.leagueAverage.totalValue).toBe(90);
  });

  it("evaluate_trade judges the hole against the league average, not raw position totals", async () => {
    const dashboard = baseDashboard();
    const power = dashboard.leagues[0]!.powerRankingsWeek;
    // Tight end is the user's smallest raw total but twice the rival's; running back is the real hole.
    power[0]!.positionValues = { QB: 20, RB: 10, WR: 30, TE: 8, FLEX: 10, K: 0, DEF: 0 };
    power[1]!.positionValues = { QB: 20, RB: 30, WR: 30, TE: 4, FLEX: 8, K: 0, DEF: 0 };
    const result = await dispatchChatTool(
      "evaluate_trade",
      { leagueId: "lg1", givePlayerIds: ["p1"], getPlayerIds: ["p2"] },
      ctxWithDashboard(dashboard),
    ) as { ok: boolean; get: Array<{ position: string }>; rosterImpact: { seasonLong: { fillsHole: boolean } } };
    expect(result.ok).toBe(true);
    expect(result.get[0]?.position).toBe("RB");
    expect(result.rosterImpact.seasonLong.fillsHole).toBe(true);
  });

  it("evaluates a trade with FantasyCalc values and waiver credit", async () => {
    const result = await dispatchChatTool(
      "evaluate_trade",
      { leagueId: "lg1", givePlayerIds: ["p1"], getPlayerIds: ["p2", "pick:2027:1:1"] },
      ctxWithDashboard(baseDashboard()),
    ) as {
      ok: boolean;
      giveTotal: number;
      getTotal: number;
      waiverAdjustment: { give: number; get: number };
      verdicts: { seasonLong: { label: string; score: number } };
      fairness: { band: string } | null;
      utility: {
        marketFairness: { band: string } | null;
        yourUtilityDelta: { weekLineupPoints: number; starterValue: number; powerRank: number };
        partnerUtilityDelta: { teamName: string; weekLineupPoints: number; starterValue: number } | null;
      };
      rosterImpact: { seasonLong: { starterValueBefore: number; starterValueAfter: number; fillsHole: boolean } };
      primaryLabel: string;
      scoringWindow: string;
      freshness: { dashboardAsOf: string; projectionsAsOf: string | null; valuesAsOf: string | null };
      marketContext: { tradeCount: number } | null;
    };
    expect(result.ok).toBe(true);
    // The market block is present either way — null when history can't load.
    if (result.marketContext != null) {
      expect(result.marketContext.tradeCount).toBeGreaterThanOrEqual(0);
    }
    expect(result.freshness.dashboardAsOf).toEqual(expect.any(String));
    expect(result.freshness.projectionsAsOf).toBeNull();
    expect(result.freshness.valuesAsOf).toBeNull();
    expect(result.giveTotal).toBe(8000);
    // Season Long in dynasty: pick has no redraft twin → 0 (do not mix dynasty pick value).
    expect(result.getTotal).toBe(6_000);
    // Pick at 0 means the "extra piece" waiver credit is also 0.
    expect(result.waiverAdjustment).toEqual({ give: 0, get: 0 });
    expect(result.scoringWindow).toBe("season_long");
    expect(result.primaryLabel).toMatch(/Accept|Lean accept|Decline/);
    expect(result.verdicts.seasonLong.label).toBe(result.primaryLabel);
    expect(typeof result.rosterImpact.seasonLong.starterValueAfter).toBe("number");
    // Utility split: fairness is the market z-band, your delta is the roster effect;
    // the pick is not on any roster, so no single partner owns the whole get side.
    expect(result.utility.marketFairness).toEqual(result.fairness);
    expect(typeof result.utility.yourUtilityDelta.weekLineupPoints).toBe("number");
    expect(result.utility.partnerUtilityDelta).toBeNull();

    const playerOnly = await dispatchChatTool(
      "evaluate_trade",
      { leagueId: "lg1", givePlayerIds: ["p1"], getPlayerIds: ["p2"] },
      ctxWithDashboard(baseDashboard()),
    ) as { ok: boolean; utility: { partnerUtilityDelta: { teamName: string; weekLineupPoints: number } | null } };
    expect(playerOnly.ok).toBe(true);
    // All incoming assets sit on the Rival roster → partner delta computed.
    expect(playerOnly.utility.partnerUtilityDelta).not.toBeNull();
    expect(playerOnly.utility.partnerUtilityDelta?.teamName).toBe("Rival");
    // No engine prose or scoring internals reach the model.
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("\"reasons\"");
    expect(serialized).not.toContain("\"verdict\":\"");
    expect(serialized).not.toContain("\"scoring\"");
  });

  it("returns this week's matchup projections", async () => {
    const result = await dispatchChatTool(
      "get_week_matchup",
      { leagueId: "lg1" },
      ctxWithDashboard(baseDashboard()),
    ) as {
      ok: boolean;
      teamProjection: number;
      opponent: { name: string } | null;
    };
    expect(result.ok).toBe(true);
    expect(result.teamProjection).toBe(120.5);
    expect(result.opponent?.name).toBe("Rival");
  });

  it("adds game lines, standings and waiver status for the matchup and league tools", async () => {
    const base = baseDashboard();
    const dashboard = {
      ...base,
      gameLines: [{ team: "KC", opponent: "LV", isHome: true, spread: -6.5, total: 45.5, impliedPoints: 26 }],
      leagues: base.leagues.map((league) => ({
        ...league,
        standings: [
          { rosterId: 1, teamName: "Mine", isUser: true, rank: 3, wins: 4, losses: 2, ties: 0, pointsFor: 801.2, pointsAgainst: 720.4, playoffSeed: 3, gamesOutOfPlayoffs: null },
          { rosterId: 2, teamName: "Rival", isUser: false, rank: 7, wins: 3, losses: 3, ties: 0, pointsFor: 760, pointsAgainst: 770, playoffSeed: null, gamesOutOfPlayoffs: 1 },
        ],
        playoffs: { teams: 6, weekStart: 15 },
        waivers: { type: "faab" as const, budget: 100, remaining: 63, position: 4, teams: 12 },
      })),
    };
    const matchup = await dispatchChatTool("get_week_matchup", { leagueId: "lg1" }, ctxWithDashboard(dashboard)) as {
      starters: Array<{ game: unknown }>;
      standing: { rank: number; playoffSeed: number | null } | null;
      opponent: { standing: { gamesOutOfPlayoffs: number | null } | null } | null;
    };
    expect(matchup.starters[0]?.game).toEqual({ opponent: "LV", isHome: true, spread: -6.5, total: 45.5, impliedPoints: 26 });
    expect(matchup.standing).toMatchObject({ rank: 3, playoffSeed: 3, playoffTeams: 6 });
    expect(matchup.opponent?.standing).toMatchObject({ rank: 7, gamesOutOfPlayoffs: 1 });

    const leagues = await dispatchChatTool("get_my_leagues", {}, ctxWithDashboard(dashboard)) as {
      leagues: Array<{ waivers: unknown; standing: { pointsFor: number } | null }>;
    };
    expect(leagues.leagues[0]?.waivers).toMatchObject({ type: "faab", remaining: 63, position: 4 });
    expect(leagues.leagues[0]?.standing?.pointsFor).toBe(801.2);
  });

  it("get_week_matchup reports a win chance from the same model as the Matchup screen", async () => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues[0]!;
    const mine = league.starters[0]!;
    league.starters = [{ ...mine, projection: 30 }];
    league.opponentTeam = { ...league.opponentTeam!, starters: [{ ...mine, playerId: "o1", name: "Their WR", projection: 10 }] };
    const matchup = await dispatchChatTool("get_week_matchup", { leagueId: "lg1" }, ctxWithDashboard(dashboard)) as {
      winChance: { you: number; opponent: number; yourRange: { low: number; high: number }; opponentRange: { low: number; high: number } } | null;
    };
    expect(matchup.winChance).not.toBeNull();
    expect(matchup.winChance!.you).toBeGreaterThan(80);
    expect(matchup.winChance!.you + matchup.winChance!.opponent).toBeGreaterThan(99.8);
    expect(matchup.winChance!.you + matchup.winChance!.opponent).toBeLessThan(100.2);
    expect(matchup.winChance!.yourRange.low).toBeLessThan(30);
    expect(matchup.winChance!.yourRange.high).toBeGreaterThan(30);
  });

  it("get_week_matchup has no win chance without an opponent lineup", async () => {
    const matchup = await dispatchChatTool("get_week_matchup", { leagueId: "lg1" }, ctxWithDashboard(baseDashboard())) as { winChance: unknown };
    expect(matchup.winChance).toBeNull();
  });

  it.each([3, null])("handles duplicate opponent names using roster ID %s", async (rosterId) => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues[0]!;
    league.opponentTeam = { ...league.opponentTeam!, rosterId, name: "Rival" };
    const row = { teamName: "Rival", isUser: false, wins: 3, losses: 3, ties: 0, pointsFor: 760, pointsAgainst: 770, playoffSeed: null, gamesOutOfPlayoffs: 1 };
    league.standings = [{ ...row, rosterId: 2, rank: 2 }, { ...row, rosterId: 3, rank: 7 }];
    const matchup = await dispatchChatTool("get_week_matchup", { leagueId: "lg1" }, ctxWithDashboard(dashboard)) as {
      opponent: { standing: { rank: number } | null };
    };
    if (rosterId === null) expect(matchup.opponent.standing).toBeNull();
    else expect(matchup.opponent.standing?.rank).toBe(7);
  });

  it("builds a player card from rankings and values", async () => {
    const result = await dispatchChatTool(
      "get_player_card",
      { playerName: "Alpha Receiver", leagueId: "lg1" },
      ctxWithDashboard(baseDashboard()),
    ) as {
      ok: boolean;
      playerId: string;
      weekly: { leagueProjection: number | null };
      seasonLongValues: Array<{ value: number }>;
    };
    expect(result.ok).toBe(true);
    expect(result.playerId).toBe("p1");
    expect(result.weekly?.leagueProjection).toBe(18.2);
    expect(result.seasonLongValues[0]?.value).toBe(8000);
  });

  it("get_player_card weekly includes range, usage, and gameTime", async () => {
    const dashboard = baseDashboard();
    dashboard.rankings[0] = {
      ...dashboard.rankings[0]!,
      projectionRange: { low: 10.1, high: 19.4 },
      gameTime: "2026-11-15T17:00:00.000Z",
    };
    dashboard.leagues[0]!.starters[0] = {
      ...dashboard.leagues[0]!.starters[0]!,
      usageProjection: 8.61,
      usageGames: 6,
      gameTime: "2026-11-15T17:00:00.000Z",
      projectionRange: { low: 10.1, high: 19.4 },
    };
    const result = await dispatchChatTool(
      "get_player_card",
      { playerId: "p1", leagueId: "lg1" },
      ctxWithDashboard(dashboard),
    ) as {
      ok: boolean;
      weekly: {
        projectionRange: { low: number; high: number } | null;
        usageProjection: number | null;
        usageGames: number;
        gameTime: string | null;
      };
    };
    expect(result.ok).toBe(true);
    expect(result.weekly.projectionRange).toEqual({ low: 10.1, high: 19.4 });
    expect(result.weekly.usageProjection).toBe(8.61);
    expect(result.weekly.usageGames).toBe(6);
    expect(result.weekly.gameTime).toBe("2026-11-15T17:00:00.000Z");
  });

  it("get_my_leagues roster stubs include gameTime", async () => {
    const dashboard = baseDashboard();
    dashboard.leagues[0]!.starters[0] = {
      ...dashboard.leagues[0]!.starters[0]!,
      gameTime: "2026-11-15T17:00:00.000Z",
    };
    const result = await dispatchChatTool("get_my_leagues", {}, ctxWithDashboard(dashboard)) as {
      ok: boolean;
      leagues: Array<{ roster: Array<{ playerId: string; gameTime: string | null }> }>;
    };
    expect(result.ok).toBe(true);
    expect(result.leagues[0]?.roster.find((row) => row.playerId === "p1")?.gameTime)
      .toBe("2026-11-15T17:00:00.000Z");
  });

  it("loadBoomBustSummary keeps aggregates and returns last-N weeklyScores", async () => {
    vi.mocked(loadSleeperPlayerWeeklySeason).mockResolvedValueOnce([
      { week: 6, game_id: "g6", status: "active", rec: 5, rec_yd: 80 },
      { week: 7, game_id: "g7", status: "active", rec: 3, rec_yd: 40 },
      { week: 8, game_id: "g8", status: "active", rec: 7, rec_yd: 110 },
    ] as never);
    const result = await loadBoomBustSummary({
      leagueId: "lg1",
      playerId: "p1",
      position: "WR",
      scoringSettings: { rec: 0.5, rec_yd: 0.1 },
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    expect(result.games).toBe(3);
    expect(result.weeklyScores).toHaveLength(3);
    expect(result.weeklyScores.map((row) => row.week)).toEqual([6, 7, 8]);
    expect(result.weeklyScores[2]?.points).toBe(14.5); // 7*0.5 + 110*0.1
    expect(result.floor).toEqual(expect.any(Number));
    expect(result.median).toEqual(expect.any(Number));
  });

  it("opponentDefenseSos reads the opponent defense cell", () => {
    const dashboard = baseDashboard();
    dashboard.strengthOfSchedule = [{
      leagueId: "lg1",
      season: 2026,
      throughWeek: 6,
      computedAt: new Date().toISOString(),
      table: {
        LV: { WR: { avg: 22.4, weeks: 4, rank: 3 }, QB: { avg: 19, weeks: 4, rank: 11 }, RB: { avg: 16, weeks: 4, rank: 9 }, TE: { avg: 11, weeks: 4, rank: 12 } },
      },
    }];
    expect(opponentDefenseSos(dashboard, "lg1", "LV", "WR")).toEqual({ avg: 22.4, rank: 3 });
    expect(opponentDefenseSos(dashboard, "lg1", "KC", "WR")).toBeNull();
  });

  it("rejects unknown player ids and missing identity args", async () => {
    const ctx = ctxWithDashboard(baseDashboard());
    expect(await dispatchChatTool("get_player_card", {}, ctx)).toEqual({
      ok: false,
      error: "Provide playerId or playerName.",
    });
    expect(await dispatchChatTool("get_player_card", { playerId: "missing-id" }, ctx)).toEqual({
      ok: false,
      error: "Player not found.",
    });
  });

  it("prefers the league-specific weekly ranking row", async () => {
    const dashboard = baseDashboard();
    dashboard.rankings = [
      {
        ...dashboard.rankings[0]!,
        leagueId: "other",
        leagueProjection: 9.9,
        leagueRank: 99,
      },
      {
        ...dashboard.rankings[0]!,
        leagueId: "lg1",
        leagueProjection: 18.2,
        leagueRank: 1,
      },
    ];
    const result = await dispatchChatTool(
      "get_player_card",
      { playerId: "p1", leagueId: "lg1" },
      ctxWithDashboard(dashboard),
    ) as { ok: boolean; weekly: { leagueProjection: number | null; leagueRank: number } };
    expect(result.ok).toBe(true);
    expect(result.weekly.leagueProjection).toBe(18.2);
    expect(result.weekly.leagueRank).toBe(1);
  });

  it("defaults omitted leagueId to the viewing league instead of leagues[0]", async () => {
    const dashboard = baseDashboard();
    const second = {
      ...dashboard.leagues[0]!,
      id: "lg2",
      name: "Second League",
      rosteredPlayerIds: ["p9"],
      starters: [],
      bench: [],
    };
    dashboard.leagues = [dashboard.leagues[0]!, second];
    expect(defaultToolLeague(dashboard, { userId: "u1", sleeperUserId: "s1", defaultLeagueId: "lg2" })?.id).toBe("lg2");
    expect(defaultToolLeague(dashboard, {
      userId: "u1",
      sleeperUserId: "s1",
      defaultLeagueId: "missing",
    }, { preferRosterOf: "p1" })).toBeNull();

    const ctx = {
      ...ctxWithDashboard(dashboard),
      defaultLeagueId: "lg2",
    };
    const result = await dispatchChatTool(
      "get_player_card",
      { playerId: "p1" },
      ctx,
    ) as { ok: boolean; leagueId: string | null };
    expect(result.ok).toBe(true);
    expect(result.leagueId).toBe("lg2");
  });
});


describe("gameLineForTeam", () => {
  it("matches Sleeper team aliases to canonical game lines", () => {
    const dashboard = baseDashboard();
    dashboard.gameLines = [{ team: "LAR", opponent: "SEA", isHome: true, spread: -3, total: 45, impliedPoints: 24 }];
    expect(gameLineForTeam(dashboard, "LA")).toEqual(gameLineForTeam(dashboard, "LAR"));
    expect(gameLineForTeam(dashboard, "LA")).toMatchObject({ opponent: "SEA", spread: -3 });
    expect(gameLineForTeam(dashboard, null)).toBeNull();
    expect(gameLineForTeam(dashboard, "KC")).toBeNull();
  });
});

describe("chatRosBudgetAllows", () => {
  const ctx = (chatDeadlineAtMs?: number): ChatToolContext => ({
    userId: "u1",
    sleeperUserId: "s1",
    chatDeadlineAtMs,
  });

  it("allows ROS loading when no chat deadline is stamped", () => {
    expect(chatRosBudgetAllows(ctx())).toBe(true);
  });

  it("allows ROS loading while the remaining chat budget covers it", () => {
    expect(chatRosBudgetAllows(ctx(Date.now() + 30_000))).toBe(true);
  });

  it("skips optional ROS loading when the remaining budget cannot cover it", () => {
    expect(chatRosBudgetAllows(ctx(Date.now() + 5_000))).toBe(false);
    expect(chatRosBudgetAllows(ctx(Date.now() - 1))).toBe(false);
  });

  it("reserves answer time: ROS yields before the deadline, not at it", () => {
    const deadlineAtMs = Date.now() + 25_000;
    // The yield instant sits 10s ahead of the hard deadline, leaving the
    // model room to serialize the tool result and finish the answer.
    expect(chatRosYieldAtMs(ctx(deadlineAtMs))).toBe(deadlineAtMs - 10_000);
    // A deadline 15s out leaves only 5s of load window: ROS is skipped.
    expect(chatRosBudgetAllows(ctx(Date.now() + 15_000))).toBe(false);
    // 25s out leaves 15s of load window: ROS runs.
    expect(chatRosBudgetAllows(ctx(deadlineAtMs))).toBe(true);
  });
});
