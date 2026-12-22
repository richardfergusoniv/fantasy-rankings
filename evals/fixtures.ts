/**
 * Frozen tool payloads for chat evals.
 *
 * Field names and nesting mirror the real dispatchChatTool returns in
 * api/_lib/chat-tools.ts, chat-tools-extended.ts, and
 * chat-tools-league.ts, with invented league data and trimmed arrays,
 * so expected answers never move when live leagues change. When a tool
 * payload shape changes, update the matching fixture in the same PR.
 * See README.md.
 */

export type FixtureSet = Record<string, unknown>;

const LEAGUE_ID = "eval-league-1";
const WEEK = 15;

const NOTE =
  "Labels and scores are deterministic; do not re-rank. The payload carries raw evidence only and no written reasons: compose the explanation from the evidence and name the deciding factor.";

const freshness = {
  dashboardAsOf: "2026-12-18T17:30:00.000Z",
  projectionsAsOf: "2026-12-18T17:00:00.000Z",
  valuesAsOf: "2026-12-18T16:00:00.000Z",
  propsPulledAt: "2026-12-18T17:30:00.000Z",
};

function evidence(usage: {
  carriesPerGame: number;
  targetsPerGame: number;
  seasonCarries: number;
  seasonTargets: number;
}) {
  return {
    usage: {
      games: 3,
      snapSharePct: 68.4,
      targetSharePct: 18.2,
      targetsPerGame: usage.targetsPerGame,
      carriesPerGame: usage.carriesPerGame,
      pprPointsPerGame: 14.7,
    },
    season: {
      games: 12,
      snapSharePct: 54.1,
      targetSharePct: 14.9,
      targetsPerGame: usage.seasonTargets,
      carriesPerGame: usage.seasonCarries,
      pprPointsPerGame: 10.9,
    },
    game: { opponent: "TB", isHome: true, spread: -3.5, total: 47.5, impliedPoints: 25.5 },
    propLines: [],
    roleChange: "none",
  };
}

export const myLeaguesFixture = {
  ok: true,
  season: 2026,
  week: WEEK,
  leagues: [
    {
      leagueId: LEAGUE_ID,
      name: "Eval Dynasty League",
      scoringLabel: "Half PPR, Superflex",
      isDynasty: true,
      record: { wins: 8, losses: 6, ties: 0 },
      standing: { rank: 4, teams: 12, record: { wins: 8, losses: 6, ties: 0 } },
      waivers: { type: "faab", budget: 100, remaining: 63 },
      teamProjection: 141.2,
      teamActual: null,
      roster: [
        {
          playerId: "p-qb1",
          name: "Josh Allen",
          team: "BUF",
          position: "QB",
          projection: 24.6,
          value: 8120,
          injuryStatus: null,
          isStarter: true,
          gameTime: null,
        },
        {
          playerId: "p-give",
          name: "George Pickens",
          team: "DAL",
          position: "WR",
          projection: 14.2,
          value: 5210,
          injuryStatus: null,
          isStarter: true,
          gameTime: null,
        },
        {
          playerId: "p-give2",
          name: "Ja'Marr Chase",
          team: "CIN",
          position: "WR",
          projection: 19.6,
          value: 9840,
          injuryStatus: null,
          isStarter: true,
          gameTime: null,
        },
        {
          playerId: "p-rb1",
          name: "Breece Hall",
          team: "NYJ",
          position: "RB",
          projection: 15.8,
          value: 7430,
          injuryStatus: null,
          isStarter: true,
          gameTime: null,
        },
      ],
      ownedPicks: [],
    },
  ],
};

export const waiversFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  scoringWindow: "dynasty",
  waivers: { type: "faab", budget: 100, remaining: 63 },
  note: `${NOTE} Pass adds are omitted from lists unless nothing stronger is available or the user asks.`,
  weakPositions: ["RB"],
  freshness,
  suggestions: [
    {
      playerId: "p-waiver-rb",
      name: "Tank Bigsby",
      position: "RB",
      team: "PHI",
      projection: 13.9,
      value: 2840,
      dropCandidate: { playerId: "p-bench-wr", name: "Dyami Brown", value: 410 },
      ros: null,
      verdicts: {
        week: { label: "Must add", score: 5.1, unit: "points gained" },
        seasonLong: { label: "Must add", score: 6.4, unit: "percent of roster value" },
        dynasty: { label: "Must add", score: 6.4, unit: "percent of roster value" },
      },
      primaryWindow: "dynasty",
      primaryLabel: "Must add",
      primaryScore: 6.4,
      hidden: false,
      evidence: evidence({ carriesPerGame: 16.3, targetsPerGame: 2.0, seasonCarries: 9.8, seasonTargets: 1.4 }),
      bid: {
        kind: "faab",
        low: 18,
        high: 27,
        remaining: 63,
        note: "Must add usually costs about 35% of the remaining budget.",
      },
    },
    {
      playerId: "p-waiver-wr",
      name: "Kayshon Boutte",
      position: "WR",
      team: "NE",
      projection: 10.2,
      value: 1620,
      dropCandidate: { playerId: "p-bench-wr", name: "Dyami Brown", value: 410 },
      ros: null,
      verdicts: {
        week: { label: "Watch", score: 0.9, unit: "points gained" },
        seasonLong: { label: "Watch", score: 1.1, unit: "percent of roster value" },
        dynasty: { label: "Watch", score: 1.1, unit: "percent of roster value" },
      },
      primaryWindow: "dynasty",
      primaryLabel: "Watch",
      primaryScore: 1.1,
      hidden: false,
      evidence: evidence({ carriesPerGame: 0.3, targetsPerGame: 6.0, seasonCarries: 0.2, seasonTargets: 4.2 }),
      bid: {
        kind: "faab",
        low: 1,
        high: 3,
        remaining: 63,
        note: "Watch usually costs about 3% of the remaining budget.",
      },
    },
  ],
};

export const lineupSwapFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  scoringWindow: "week",
  note: NOTE,
  freshness,
  currentStarterProjection: 138.4,
  optimizedStarterProjection: 142.1,
  projectionDelta: 3.7,
  swaps: [
    {
      slot: "FLEX",
      verdict: { label: "Start", score: 68, unit: "win chance percent" },
      start: {
        playerId: "p-flex-in",
        name: "Rico Dowdle",
        position: "RB",
        team: "CAR",
        slot: "FLEX",
        projection: 14.8,
        projectionSource: "vegas",
        projectionRange: { low: 9.2, high: 20.4 },
        usageProjection: 13.6,
        usageGames: 11,
        gameTime: null,
        opponent: "TB",
        strengthOfSchedule: null,
        evidence: evidence({ carriesPerGame: 18.0, targetsPerGame: 2.7, seasonCarries: 12.4, seasonTargets: 2.1 }),
      },
      sit: {
        playerId: "p-flex-out",
        name: "Tyler Lockett",
        position: "WR",
        team: "LV",
        slot: "FLEX",
        projection: 9.1,
        projectionSource: "vegas",
        projectionRange: { low: 4.8, high: 13.9 },
        usageProjection: 8.4,
        usageGames: 12,
        gameTime: null,
        opponent: "HOU",
        strengthOfSchedule: null,
        evidence: evidence({ carriesPerGame: 0.0, targetsPerGame: 4.3, seasonCarries: 0.1, seasonTargets: 5.1 }),
      },
    },
  ],
  optimizedStarters: [
    { playerId: "p-qb1", name: "Josh Allen", position: "QB", slot: "QB", projection: 24.6, projectionSource: "vegas" },
    { playerId: "p-flex-in", name: "Rico Dowdle", position: "RB", slot: "FLEX", projection: 14.8, projectionSource: "vegas" },
  ],
};

export const lineupOptimalFixture = {
  ...lineupSwapFixture,
  currentStarterProjection: 142.1,
  optimizedStarterProjection: 142.1,
  projectionDelta: 0,
  swaps: [],
};

function tradeFixture(args: {
  give: { playerId: string; name: string; position: string; value: number };
  get: { playerId: string; name: string; position: string; value: number };
  label: string;
  weekLabel: string;
  score: number;
  weekScore: number;
}) {
  const margin = args.get.value - args.give.value;
  return {
    ok: true,
    leagueId: LEAGUE_ID,
    formatKey: "dynasty-2qb-12t-0.5ppr",
    scoringWindow: "dynasty",
    note: NOTE,
    freshness,
    marketContext: null,
    give: [args.give],
    get: [args.get],
    giveTotal: args.give.value,
    getTotal: args.get.value,
    waiverAdjustment: 0,
    giveAdjustedTotal: args.give.value,
    getAdjustedTotal: args.get.value,
    margin,
    verdicts: {
      week: { label: args.weekLabel, score: args.weekScore, unit: "points gained" },
      seasonLong: { label: args.label, score: args.score, unit: "percent of roster value" },
      dynasty: { label: args.label, score: args.score, unit: "percent of roster value" },
    },
    fairness: null,
    utility: {
      marketFairness: null,
      yourUtilityDelta: {
        weekLineupPoints: args.weekScore,
        starterValue: margin,
        powerRank: margin >= 0 ? -1 : 1,
        dynastyStarterValue: margin,
        restOfSeason: null,
      },
      partnerUtilityDelta: null,
    },
    injuryExposure: null,
    rosterImpact: {
      week: { lineupPointsBefore: 138.4, lineupPointsAfter: 138.4 + args.weekScore },
      seasonLong: {
        starterValueBefore: 41200,
        starterValueAfter: 41200 + margin,
        powerRankBefore: 3,
        powerRankAfter: margin >= 0 ? 2 : 4,
        fillsHole: margin >= 0,
      },
      dynasty: {
        starterValueBefore: 41200,
        starterValueAfter: 41200 + margin,
        powerRankBefore: 3,
        powerRankAfter: margin >= 0 ? 2 : 4,
        fillsHole: margin >= 0,
      },
    },
    primaryLabel: args.label,
    primaryScore: args.score,
    unsupportedSettings: [],
  };
}

export const tradeAcceptFixture = tradeFixture({
  give: { playerId: "p-give", name: "George Pickens", position: "WR", value: 5210 },
  get: { playerId: "p-get", name: "Bucky Irving", position: "RB", value: 5980 },
  label: "Accept",
  weekLabel: "Lean accept",
  score: 4.2,
  weekScore: 1.8,
});

export const tradeDeclineFixture = tradeFixture({
  give: { playerId: "p-give2", name: "Ja'Marr Chase", position: "WR", value: 9840 },
  get: { playerId: "p-get2", name: "Travis Etienne", position: "RB", value: 4310 },
  label: "Decline",
  weekLabel: "Decline",
  score: -9.8,
  weekScore: -6.9,
});

export const tradeIdeasFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  formatKey: "dynasty-2qb-12t-0.5ppr",
  scoringWindow: "dynasty",
  note: NOTE,
  freshness,
  marketContext: null,
  myNeeds: ["RB"],
  mySurplus: ["TE"],
  suggestions: [
    {
      partner: "Gridiron Gurus",
      partnerRosterId: 7,
      give: [{ playerId: "p-give3", name: "Sam LaPorta", position: "TE", value: 3980 }],
      get: [{ playerId: "p-get3", name: "James Cook", position: "RB", value: 6120 }],
      giveTotal: 3980,
      getTotal: 6120,
      adjustedGive: 3980,
      adjustedGet: 6120,
      margin: 2140,
      verdicts: {
        week: { label: "Lean accept", score: 2.4, unit: "points gained" },
        seasonLong: { label: "Lean accept", score: 3.1, unit: "percent of roster value" },
        dynasty: { label: "Lean accept", score: 3.1, unit: "percent of roster value" },
      },
      fairness: null,
      utility: {
        marketFairness: null,
        yourUtilityDelta: {
          weekLineupPoints: 2.4,
          starterValue: 2140,
          powerRank: -1,
          dynastyStarterValue: 2140,
          restOfSeason: null,
        },
        partnerUtilityDelta: {
          teamName: "Gridiron Gurus",
          weekLineupPoints: -1.2,
          starterValue: -2140,
          restOfSeason: null,
        },
      },
      injuryExposure: null,
      rosterImpact: {
        week: { lineupPointsBefore: 138.4, lineupPointsAfter: 140.8 },
        seasonLong: {
          starterValueBefore: 41200,
          starterValueAfter: 43340,
          powerRankBefore: 3,
          powerRankAfter: 2,
          fillsHole: true,
        },
      },
      primaryWindow: "dynasty",
      primaryLabel: "Lean accept",
      primaryScore: 3.1,
    },
  ],
};

export const matchupFixture = {
  ok: true,
  season: 2026,
  week: WEEK,
  leagueId: LEAGUE_ID,
  name: "Eval Dynasty League",
  record: { wins: 8, losses: 6, ties: 0 },
  standing: { rank: 4, teams: 12, record: { wins: 8, losses: 6, ties: 0 } },
  teamProjection: 141.2,
  teamActual: null,
  winChance: {
    you: 64,
    opponent: 36,
    yourRange: { low: 118.5, high: 164.9 },
    opponentRange: { low: 110.2, high: 155.6 },
    basis:
      "Current lineups. Finished games count actual points, live games blend actual with projection, unplayed games use the app's projection. Ranges are the middle 80% of outcomes.",
  },
  suggestion: null,
  starters: [],
  bench: [],
  opponent: {
    name: "Gridiron Gurus",
    standing: { rank: 2, teams: 12, record: { wins: 10, losses: 4, ties: 0 } },
    teamProjection: 132.7,
    teamActual: null,
    starters: [],
  },
  gameLineNote:
    "game: this week's line for the player's NFL team. spread < 0 means favored; impliedPoints is what the line expects that team to score.",
};

export const playoffOddsFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  throughWeek: 14,
  playoffTeams: 6,
  regularSeasonEndsWeek: 14,
  method:
    "Simulated 20000 seasons from the Projected standings: each remaining game is decided by the two teams' projected lineup scores that week (the current week from the app's projections, later weeks from Sleeper's, which include injury timelines and byes) with typical weekly variance. An estimate built on projections, not an app score. Future roster moves and lineup choices would change it.",
  caveats: ["Seeding is wins, then points for."],
  you: {
    record: { wins: 8, losses: 6, ties: 0 },
    playoffPct: 78,
    topSeedPct: 12,
    lastPlacePct: 0,
    projectedWins: 8.6,
    status: "in the race",
    remainingGames: [],
    finalWinScenarios: [],
  },
  teams: [
    {
      teamName: "Your Team",
      isUser: true,
      record: { wins: 8, losses: 6, ties: 0 },
      playoffPct: 78,
      lastPlacePct: 0,
      projectedWins: 8.6,
    },
    {
      teamName: "Gridiron Gurus",
      isUser: false,
      record: { wins: 10, losses: 4, ties: 0 },
      playoffPct: 91,
      lastPlacePct: 0,
      projectedWins: 10.4,
    },
  ],
};

export const propBoardFixture = {
  ok: true,
  season: 2026,
  week: WEEK,
  leagueId: LEAGUE_ID,
  pulledAt: "2026-12-18T17:30:00.000Z",
  totalLines: 2,
  historyThroughWeek: 14,
  note: "history grades this season's prior played weeks against THIS week's line, over side; pushes are excluded from hitRate and a null history means no graded weeks (unsupported market, no stats coverage, or the player has not played). Lines are the stored consensus snapshot (line, odds, bookCount, move since open), not live odds. A hit record is evidence, not a guarantee.",
  board: [
    {
      playerId: "p-prop1",
      name: "Josh Allen",
      team: "BUF",
      position: "QB",
      stat: "pass_yd",
      line: 261.5,
      overOdds: -115,
      underOdds: -105,
      bookCount: 6,
      openLine: 258.5,
      move: 3,
      sleeper: null,
      history: { games: 13, overs: 9, unders: 4, pushes: 0, hitRate: 0.692, underRate: 0.308, cells: [] },
    },
    {
      playerId: "p-prop2",
      name: "Ja'Marr Chase",
      team: "CIN",
      position: "WR",
      stat: "rec_yd",
      line: 84.5,
      overOdds: -110,
      underOdds: -110,
      bookCount: 6,
      openLine: 84.5,
      move: 0,
      sleeper: null,
      history: { games: 13, overs: 8, unders: 5, pushes: 0, hitRate: 0.615, underRate: 0.385, cells: [] },
    },
  ],
};

export const playerCardFixture = {
  ok: true,
  playerId: "p-rb1",
  name: "Breece Hall",
  team: "NYJ",
  position: "RB",
  injuryStatus: null,
  weekly: {
    leagueProjection: 15.8,
    vegasProjection: 15.8,
    sleeperProjection: 16.4,
    projectionSource: "vegas",
    leagueRank: 6,
    opponent: "MIA",
    isBye: false,
    projectionRange: { low: 10.1, high: 21.9 },
    usageProjection: 15.1,
    usageGames: 12,
    gameTime: null,
  },
  seasonLongValues: [
    { formatKey: "dynasty-2qb-12t-0.5ppr", value: 7430, overallRank: 18, positionRank: 5, trend30Day: 120 },
  ],
  trending: null,
  boomBust: null,
  news: [],
  leagueId: LEAGUE_ID,
};

export const searchPlayersFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  scoringLabel: "Half PPR, Superflex",
  note: "weekProjection is league-scored for this week; value is FantasyCalc trade value in this league's format; sleeperAdds/Drops are recent Sleeper-wide trends.",
  players: [
    {
      playerId: "p-rb1",
      name: "Breece Hall",
      team: "NYJ",
      position: "RB",
      weekProjection: 15.8,
      weekRank: 6,
      opponent: "MIA",
      isBye: false,
      injuryStatus: null,
      value: 7430,
      overallRank: 18,
      positionRank: 5,
      valueTrend30Day: 120,
      sleeperAdds: null,
      sleeperDrops: null,
      owner: "you",
    },
  ],
};

export const powerRankingsFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  name: "Eval Dynasty League",
  horizon: "dynasty",
  teams: [
    {
      rank: 1,
      teamName: "Gridiron Gurus",
      record: { wins: 10, losses: 4, ties: 0 },
      totalValue: 114.3,
      futurePickValue: 8.2,
      positionValues: { QB: 24.6, RB: 27.9, WR: 33.4, TE: 9.8, FLEX: 14.6, K: 2.1, DEF: 1.9 },
      isUser: false,
    },
    {
      rank: 3,
      teamName: "Your Team",
      record: { wins: 8, losses: 6, ties: 0 },
      totalValue: 108.6,
      futurePickValue: 6.1,
      positionValues: { QB: 23.8, RB: 25.6, WR: 32.5, TE: 9.1, FLEX: 13.9, K: 2.0, DEF: 1.7 },
      isUser: true,
    },
  ],
  leagueAverage: {
    totalValue: 98.4,
    futurePickValue: 5.9,
    positionValues: { QB: 21.2, RB: 23.4, WR: 29.6, TE: 8.4, FLEX: 12.1, K: 1.9, DEF: 1.8 },
  },
  standings: [],
  playoffs: null,
};

/**
 * search_players payload resolving named trade participants to IDs, so
 * a model that looks players up before evaluate_trade can complete
 * the production-faithful sequence instead of guessing IDs.
 */
export function tradeLookupFixture(
  players: Array<{
    playerId: string;
    name: string;
    team: string;
    position: string;
    value: number;
    owner: string;
  }>,
) {
  return {
    ok: true,
    leagueId: LEAGUE_ID,
    week: WEEK,
    scoringLabel: "Half PPR, Superflex",
    note: "weekProjection is league-scored for this week; value is FantasyCalc trade value in this league's format; sleeperAdds/Drops are recent Sleeper-wide trends.",
    players: players.map((player) => ({
      playerId: player.playerId,
      name: player.name,
      team: player.team,
      position: player.position,
      weekProjection: null,
      weekRank: null,
      opponent: null,
      isBye: false,
      injuryStatus: null,
      value: player.value,
      overallRank: null,
      positionRank: null,
      valueTrend30Day: null,
      sleeperAdds: null,
      sleeperDrops: null,
      owner: player.owner,
    })),
  };
}
