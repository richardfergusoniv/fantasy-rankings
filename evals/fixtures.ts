/**
 * Frozen tool payloads for chat evals.
 *
 * Shapes mirror the real dispatchChatTool returns (field names, labels,
 * note strings) with invented league data, so expected answers never move
 * when live leagues change. When a tool payload shape changes in
 * api/_lib/chat-tools*.ts, update the matching fixture in the same PR.
 * See README.md.
 */

export type FixtureSet = Record<string, unknown>;

const LEAGUE_ID = "eval-league-1";
const WEEK = 15;

const NOTE =
  "Labels and scores are deterministic; do not re-rank. The payload carries raw evidence only and no written reasons: compose the explanation from the evidence and name the deciding factor.";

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
      standing: 4,
      waivers: { type: "faab", budget: 100, remaining: 63 },
      teamProjection: 141.2,
      teamActual: null,
      roster: [
        { playerId: "p-qb1", name: "Josh Allen", position: "QB", team: "BUF", projection: 24.6 },
        { playerId: "p-rb1", name: "Breece Hall", position: "RB", team: "NYJ", projection: 15.8 },
        { playerId: "p-wr1", name: "Ja'Marr Chase", position: "WR", team: "CIN", projection: 19.4 },
      ],
      ownedPicks: [],
    },
  ],
};

const freshness = { asOf: "2026-12-18T17:30:00.000Z", week: WEEK, stale: false };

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
      primaryWindow: "dynasty",
      primaryLabel: "Must add",
      primaryScore: 6.4,
      verdicts: {
        week: { label: "Must add", score: 5.1, unit: "points gained" },
        seasonLong: { label: "Must add", score: 6.4, unit: "percent of roster value" },
        dynasty: { label: "Must add", score: 6.4, unit: "percent of roster value" },
      },
      evidence: {
        usageTrend: { carriesPerGameLast3: 16.3, carriesPerGameSeason: 9.8 },
        gameLine: { spread: -3.5, total: 47.5 },
      },
      bid: { label: "Must add", low: 18, high: 27 },
      ros: null,
    },
    {
      playerId: "p-waiver-wr",
      name: "Kayshon Boutte",
      position: "WR",
      team: "NE",
      projection: 10.2,
      value: 1620,
      dropCandidate: { playerId: "p-bench-wr", name: "Dyami Brown", value: 410 },
      primaryWindow: "dynasty",
      primaryLabel: "Watch",
      primaryScore: 1.1,
      verdicts: {
        week: { label: "Watch", score: 0.9, unit: "points gained" },
        seasonLong: { label: "Watch", score: 1.1, unit: "percent of roster value" },
        dynasty: { label: "Watch", score: 1.1, unit: "percent of roster value" },
      },
      evidence: {
        usageTrend: { targetsPerGameLast3: 6.0, targetsPerGameSeason: 4.2 },
        gameLine: { spread: 2.5, total: 43.5 },
      },
      bid: { label: "Watch", low: 1, high: 3 },
      ros: null,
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
        usageProjection: 13.6,
        usageGames: 11,
        opponent: "TB",
        evidence: { usageTrend: { carriesPerGameLast3: 18.0, carriesPerGameSeason: 12.4 } },
      },
      sit: {
        playerId: "p-flex-out",
        name: "Tyler Lockett",
        position: "WR",
        team: "LV",
        slot: "FLEX",
        projection: 9.1,
        projectionSource: "vegas",
        usageProjection: 8.4,
        usageGames: 12,
        opponent: "HOU",
        evidence: { usageTrend: { targetsPerGameLast3: 4.3, targetsPerGameSeason: 5.1 } },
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

export const tradeAcceptFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  note: NOTE,
  freshness,
  give: [{ playerId: "p-give", name: "George Pickens", position: "WR", team: "DAL", value: 5210 }],
  get: [{ playerId: "p-get", name: "Bucky Irving", position: "RB", team: "TB", value: 5980 }],
  verdicts: {
    week: { label: "Lean accept", score: 1.8, unit: "points gained" },
    seasonLong: { label: "Accept", score: 4.2, unit: "percent of roster value" },
    dynasty: { label: "Accept", score: 4.2, unit: "percent of roster value" },
  },
  primaryWindow: "dynasty",
  primaryLabel: "Accept",
  valueGap: 770,
  marketContext: null,
};

export const tradeDeclineFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  note: NOTE,
  freshness,
  give: [{ playerId: "p-give2", name: "Ja'Marr Chase", position: "WR", team: "CIN", value: 9840 }],
  get: [{ playerId: "p-get2", name: "Travis Etienne", position: "RB", team: "JAX", value: 4310 }],
  verdicts: {
    week: { label: "Decline", score: -6.9, unit: "points gained" },
    seasonLong: { label: "Decline", score: -9.8, unit: "percent of roster value" },
    dynasty: { label: "Decline", score: -9.8, unit: "percent of roster value" },
  },
  primaryWindow: "dynasty",
  primaryLabel: "Decline",
  valueGap: -5530,
  marketContext: null,
};

export const tradeIdeasFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  note: NOTE,
  freshness,
  ideas: [
    {
      partnerTeam: "Gridiron Gurus",
      give: [{ playerId: "p-give3", name: "Sam LaPorta", position: "TE", team: "DET", value: 3980 }],
      get: [{ playerId: "p-get3", name: "James Cook", position: "RB", team: "BUF", value: 6120 }],
      primaryLabel: "Lean accept",
      verdicts: {
        week: { label: "Lean accept", score: 2.4, unit: "points gained" },
        dynasty: { label: "Lean accept", score: 3.1, unit: "percent of roster value" },
      },
      marketContext: null,
    },
  ],
};

export const matchupFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  winChance: { you: 64, opponent: 36 },
  basis:
    "Current lineups. Finished games count actual points, live games blend actual with projection, unplayed games use the app's projection. Ranges are the middle 80% of outcomes.",
  you: { teamName: "Your Team", projection: 141.2, range: { low: 118.5, high: 164.9 } },
  opponent: { teamName: "Gridiron Gurus", projection: 132.7, range: { low: 110.2, high: 155.6 } },
};

export const playoffOddsFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  method:
    "Simulated 20000 seasons from the Projected standings: each remaining game is decided by the two teams' projected lineup scores that week with typical weekly variance. An estimate built on projections, not an app score. Future roster moves and lineup choices would change it.",
  you: { teamName: "Your Team", playoffOdds: 0.78, byeOdds: 0.12, titleOdds: 0.09 },
  teams: [
    { teamName: "Your Team", isUser: true, playoffOdds: 0.78 },
    { teamName: "Gridiron Gurus", isUser: false, playoffOdds: 0.91 },
  ],
};

export const propBoardFixture = {
  ok: true,
  week: WEEK,
  pulledAt: "2026-12-18T17:30:00.000Z",
  props: [
    {
      playerId: "p-prop1",
      name: "Josh Allen",
      position: "QB",
      team: "BUF",
      stat: "pass_yd",
      line: 261.5,
      overOdds: -115,
      underOdds: -105,
      hitRecord: { hits: 9, weeks: 13 },
    },
    {
      playerId: "p-prop2",
      name: "Ja'Marr Chase",
      position: "WR",
      team: "CIN",
      stat: "rec_yd",
      line: 84.5,
      overOdds: -110,
      underOdds: -110,
      hitRecord: { hits: 8, weeks: 13 },
    },
  ],
};

export const playerCardFixture = {
  ok: true,
  player: {
    playerId: "p-rb1",
    name: "Breece Hall",
    position: "RB",
    team: "NYJ",
    injuryStatus: null,
    projection: 15.8,
    projectionSource: "vegas",
    opponent: "MIA",
    value: 7430,
    usageTrend: { carriesPerGameLast3: 17.7, carriesPerGameSeason: 15.2, targetsPerGameLast3: 4.0 },
  },
};

export const searchPlayersFixture = {
  ok: true,
  players: [
    { playerId: "p-rb1", name: "Breece Hall", position: "RB", team: "NYJ", rosteredBy: "Your Team" },
  ],
};

export const powerRankingsFixture = {
  ok: true,
  leagueId: LEAGUE_ID,
  week: WEEK,
  teams: [
    { teamName: "Gridiron Gurus", isUser: false, rank: 1, total: 114.3 },
    { teamName: "Your Team", isUser: true, rank: 3, total: 108.6 },
    { teamName: "Waiver Wire Wizards", isUser: false, rank: 5, total: 101.2 },
  ],
  you: { teamName: "Your Team", rank: 3, total: 108.6 },
};
