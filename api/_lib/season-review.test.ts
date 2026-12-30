import { describe, expect, it, vi } from "vitest";
import type { Dashboard } from "./dashboard-schemas.js";
import type { SleeperMatchupRow } from "./league-schedule.js";
import type { WeekProjections } from "./sleeper-week-projections.js";

vi.mock("./db.js", () => ({ db: {}, schema: {} }));
vi.mock("./dashboard-build.js", () => ({ readUserDashboardCache: vi.fn() }));
vi.mock("./auth.js", () => ({ resolveSleeperUserId: vi.fn() }));
vi.mock("./viewer-league-access.js", () => ({ viewerBelongsToLeague: vi.fn() }));
vi.mock("./nfl-players-cache.js", () => ({ loadNflPlayersMap: vi.fn() }));
vi.mock("./user-leagues.js", () => ({ readNflState: vi.fn() }));

import {
  bestPickup,
  bestReasonableMoves,
  faabRemaining,
  byeCount,
  loadSeasonReview,
  lossCause,
  medianScore,
  replayBracket,
  reviewCurrentWeek,
  roundWeeks,
  seedClassOf,
  standingsFrom,
  swapKind,
  verdictLabel,
  type LineupPlayer,
  type PickupCandidate,
  type SleeperWaiverTransaction,
  type SleeperBracketGame,
  type WeekScores,
} from "./season-review.js";

type League = Dashboard["leagues"][number];
const p = (playerId: string, position: string, projected: number | null, points: number): LineupPlayer => ({ playerId, position, name: playerId, projected, points });
const nobody = () => false;

describe("reasonable start/sit", () => {
  it("offers a bench player whose projection was close and refuses one that was far behind", () => {
    const starter = p("s", "WR", 10, 2);
    expect(swapKind("WR", starter, p("close", "WR", 7.6, 15), nobody)).toBe("start-sit");
    expect(swapKind("WR", starter, p("far", "WR", 6.9, 30), nobody)).toBeNull();
  });
  it("never benches a protected starter, however close the call", () => {
    expect(swapKind("WR", p("stud", "WR", 10, 1), p("b", "WR", 10, 20), (id) => id === "stud")).toBeNull();
  });
  it("never benches a starter projected 12 or more for someone projected lower", () => {
    expect(swapKind("RB", p("s", "RB", 12.7, 2), p("b", "RB", 10.8, 17), nobody)).toBeNull();
    expect(swapKind("RB", p("s", "RB", 12.7, 2), p("b", "RB", 13, 17), nobody)).toBe("start-sit");
  });
  it("needs a projection on the bench player and a slot he fits", () => {
    expect(swapKind("WR", p("s", "WR", 8, 2), p("out", "WR", null, 20), nobody)).toBeNull();
    expect(swapKind("WR", p("s", "WR", 8, 2), p("rb", "RB", 8, 20), nobody)).toBeNull();
    expect(swapKind("FLEX", p("s", "WR", 8, 2), p("rb", "RB", 8, 20), nobody)).toBe("start-sit");
  });
  it.each([null, 0])("keeps starters with projection %s unless explicitly inactive", (projection) => {
    const starter = p("lamb", "WR", projection, 0);
    const replacement = p("b", "WR", 9, 30);
    expect(swapKind("WR", starter, replacement, () => true)).toBeNull();
    expect(swapKind("WR", starter, replacement, nobody)).toBeNull();
    expect(swapKind("WR", { ...starter, confirmedInactive: true }, replacement, () => true)).toBe("inactive");
    expect(swapKind("WR", null, replacement, nobody)).toBe("inactive");
  });
  it("counts a fraction that flips a loss and never reuses a bench player", () => {
    const lineup = ["a", "b"].map((id) => ({ slot: "WR", player: p(id, "WR", 9, 8.9) }));
    const bench = p("c", "WR", 9, 9.1);
    expect(bestReasonableMoves(lineup, [bench, bench], nobody)).toMatchObject([{ gain: 0.2 }]);
  });
  it("picks the combination of swaps worth the most and uses each bench player once", () => {
    const lineup = [
      { slot: "WR", player: p("w1", "WR", 9, 2) },
      { slot: "WR", player: p("w2", "WR", 9, 6) },
      { slot: "FLEX", player: p("f", "RB", 8, 4) },
    ];
    const bench = [p("a", "WR", 8.5, 20), p("b", "WR", 8, 12), p("c", "TE", 2, 40)];
    const moves = bestReasonableMoves(lineup, bench, nobody);
    // a (+18 over w1) and b: +8 over the flex beats +6 over w2. c projected too low to be reasonable.
    expect(moves.map((move) => [move.sit.playerId, move.start.playerId, move.gain])).toEqual([["w1", "a", 18], ["f", "b", 8]]);
  });
  it("makes no move that would not have scored more", () => {
    expect(bestReasonableMoves([{ slot: "QB", player: p("q", "QB", 15, 20) }], [p("b", "QB", 15, 19)], nobody)).toEqual([]);
  });
});

describe("waiver pickups", () => {
  const fa = (playerId: string, position: string, projected: number, kind: PickupCandidate["kind"] = "free-agent", bid: number | null = null): PickupCandidate => ({ ...p(playerId, position, projected, 0), kind, bid });
  const lineup = [
    { slot: "QB", player: p("qb", "QB", 17, 10) },
    { slot: "TE", player: p("te", "TE", 6, 2) },
    { slot: "K", player: p("k", "K", 7, 3) },
  ];
  const skill = (slot: string) => slot !== "K" && slot !== "DEF";
  it("picks the available player whose projection beat a starter's by the most, not the one who scored most", () => {
    const choice = bestPickup(lineup, [fa("te2", "TE", 8.4), fa("qb2", "QB", 18), fa("te3", "TE", 7)], nobody, skill);
    expect(choice).toMatchObject({ slotIndex: 1, candidate: { playerId: "te2" } });
  });
  it("needs a higher projection than the starter, and leaves protected starters alone", () => {
    expect(bestPickup(lineup, [fa("te2", "TE", 6)], nobody, skill)).toBeNull();
    expect(bestPickup(lineup, [fa("qb2", "QB", 25)], (id) => id === "qb", skill)).toBeNull();
  });
  it("requires confirmed inactivity to replace an unprojected starter with a pickup", () => {
    const hurt = [{ slot: "TE", player: p("te", "TE", null, 0) }];
    expect(bestPickup(hurt, [fa("te2", "TE", 3)], () => true, skill)).toBeNull();
    expect(bestPickup(hurt, [fa("te2", "TE", 3)], nobody, skill)).toBeNull();
    hurt[0]!.player.confirmedInactive = true;
    expect(bestPickup(hurt, [fa("te2", "TE", 3)], () => true, skill)).toMatchObject({ candidate: { playerId: "te2" } });
  });
  it("keeps kickers and defenses to their own slot filter, and prefers a free agent on a tie", () => {
    expect(bestPickup(lineup, [fa("k2", "K", 9)], nobody, skill)).toBeNull();
    expect(bestPickup(lineup, [fa("k2", "K", 9)], nobody, (slot) => slot === "K")).toMatchObject({ slotIndex: 2 });
    expect(bestPickup(lineup, [fa("c", "TE", 8, "claim", 5), fa("f", "TE", 8)], nobody, skill)).toMatchObject({ candidate: { playerId: "f" } });
  });
  it("counts FAAB left going into a week from the winning bids before it", () => {
    const waiver = (rosterId: number, bid: number, status = "complete"): SleeperWaiverTransaction => ({ type: "waiver", status, roster_ids: [rosterId], settings: { waiver_bid: bid } });
    const byWeek = new Map([[1, [waiver(1, 30), waiver(2, 50), waiver(1, 10, "failed")]], [2, [waiver(1, 25)]], [3, [waiver(1, 40)]]]);
    expect(faabRemaining(100, byWeek, 1, 1)).toBe(100);
    expect(faabRemaining(100, byWeek, 1, 3)).toBe(45);
    expect(faabRemaining(50, byWeek, 1, 4)).toBe(0);
    // FAAB sent in a trade is gone; FAAB received is there to spend. Only completed trades in earlier weeks count.
    const trade = (sender: number, receiver: number, amount: number, status = "complete"): SleeperWaiverTransaction => ({ type: "trade", status, roster_ids: [sender, receiver], waiver_budget: [{ sender, receiver, amount }] });
    const traded = new Map([[1, [waiver(1, 30), trade(1, 2, 50), trade(1, 2, 5, "failed")]], [2, [trade(3, 1, 20)]]]);
    expect(faabRemaining(100, traded, 1, 2)).toBe(20);
    expect(faabRemaining(100, traded, 2, 2)).toBe(150);
    expect(faabRemaining(100, traded, 1, 3)).toBe(40);
  });
});

describe("loss cause and verdict", () => {
  const base = { points: 100, projected: 120, bestPoints: 100, opponentPoints: 110, opponentProjected: 105 };
  it("orders the causes: fixable, then bust, then opponent boom, then outmatched", () => {
    expect(lossCause({ ...base, bestPoints: 111 })).toBe("fixable");
    expect(lossCause({ ...base, bestPoints: 105, pickupPoints: 112 })).toBe("pickup");
    expect(lossCause(base)).toBe("busted");
    expect(lossCause({ ...base, points: 118, opponentPoints: 130 })).toBe("opponent");
    expect(lossCause({ ...base, projected: 95, points: 96, opponentPoints: 108 })).toBe("outmatched");
  });
  it("calls a season by the fixable share of losses, and of the pivotal ones", () => {
    expect(verdictLabel(5, 1, 0, 0)).toBe("unlucky");
    expect(verdictLabel(8, 3, 0, 0)).toBe("mixed");
    expect(verdictLabel(6, 3, 0, 0)).toBe("manager");
    // One fixable loss in five overall, but it was one of the two that decided the season.
    expect(verdictLabel(5, 1, 2, 1)).toBe("manager");
    expect(verdictLabel(0, 0, 0, 0)).toBe("unlucky");
  });
});

describe("standings and seeds", () => {
  const week = (n: number, scores: Record<number, number>, pairs: Array<[number, number]>): WeekScores => ({ week: n, scores: new Map(Object.entries(scores).map(([id, v]) => [Number(id), v])), pairs });
  const weeks = [
    week(1, { 1: 100, 2: 90, 3: 80, 4: 70 }, [[1, 2], [3, 4]]),
    week(2, { 1: 60, 2: 95, 3: 85, 4: 90 }, [[1, 3], [2, 4]]),
  ];
  it("ranks by record then points, and gives byes to the seeds a bracket leaves over", () => {
    expect(byeCount(6)).toBe(2);
    expect(byeCount(4)).toBe(0);
    expect(byeCount(0)).toBe(0);
    expect(seedClassOf(2, 6)).toBe("bye");
    expect(seedClassOf(6, 6)).toBe("in");
    expect(seedClassOf(7, 6)).toBe("out");
    const table = standingsFrom(weeks, [1, 2, 3, 4], 2, false);
    expect(table.map((row) => [row.rosterId, row.wins, row.losses, row.seed])).toEqual([[3, 2, 0, 1], [2, 1, 1, 2], [1, 1, 1, 3], [4, 0, 2, 4]]);
  });
  it("replays the season with one team's corrected scores", () => {
    const table = standingsFrom(weeks, [1, 2, 3, 4], 2, false, { rosterId: 1, points: new Map([[2, 86]]) });
    expect(table.find((row) => row.rosterId === 1)).toMatchObject({ wins: 2, losses: 0, seed: 1, pointsFor: 186 });
    expect(table.find((row) => row.rosterId === 3)).toMatchObject({ wins: 1, losses: 1 });
  });
  it("adds a result against the median in a median league", () => {
    expect(medianScore([70, 80, 90, 100])).toBe(85);
    const table = standingsFrom([weeks[0]!], [1, 2, 3, 4], 2, true);
    expect(table.find((row) => row.rosterId === 1)).toMatchObject({ wins: 2, losses: 0 });
    expect(table.find((row) => row.rosterId === 2)).toMatchObject({ wins: 1, losses: 1 });
    expect(table.find((row) => row.rosterId === 3)).toMatchObject({ wins: 1, losses: 1 });
  });
});

describe("bracket replay", () => {
  // Six teams, two byes: 3 v 6 and 4 v 5, then 1 and 2 host the winners.
  const bracket: SleeperBracketGame[] = [
    { r: 1, m: 1, t1: 14, t2: 15 },
    { r: 1, m: 2, t1: 13, t2: 16 },
    { r: 2, m: 3, t1: 11, t2: null, t2_from: { w: 1 } },
    { r: 2, m: 4, t1: 12, t2: null, t2_from: { w: 2 } },
    { r: 2, m: 5, t1: null, t2: null, t1_from: { l: 1 }, t2_from: { l: 2 }, p: 5 },
    { r: 3, m: 6, t1: null, t2: null, t1_from: { w: 3 }, t2_from: { w: 4 }, p: 1 },
    { r: 3, m: 7, t1: null, t2: null, t1_from: { l: 3 }, t2_from: { l: 4 }, p: 3 },
  ];
  const actualSeeds = [11, 12, 13, 14, 15, 16];
  const points: Record<number, Record<number, number>> = {
    15: { 11: 100, 12: 100, 13: 90, 14: 120, 15: 110, 16: 80 },
    16: { 11: 100, 12: 130, 13: 125, 14: 105, 15: 95, 16: 70 },
  };
  const pointsOf = (id: number, week: number) => points[week]?.[id] ?? null;
  const teamName = (id: number) => `Team ${id}`;
  const base = { bracket, actualSeeds, playoffWeekStart: 15, roundType: 0, pointsOf, teamName };

  it("works out round weeks for one-week rounds, a two-week final, and two-week rounds", () => {
    expect(roundWeeks(3, 3, 15, 0)).toEqual([17]);
    expect(roundWeeks(3, 3, 14, 1)).toEqual([16, 17]);
    expect(roundWeeks(2, 2, 14, 2)).toEqual([16, 17]);
  });
  it("follows a team through the bracket as it was seeded", () => {
    const path = replayBracket({ ...base, seeds: actualSeeds, rosterId: 14 })!;
    expect(path.madePlayoffs).toBe(true);
    expect(path.bye).toBe(false);
    expect(path.games.map((game) => [game.round, game.opponentRosterId, game.result])).toEqual([[1, 15, "W"], [2, 11, "W"], [3, 12, "pending"]]);
    expect(path.champion).toBe(false);
  });
  it("re-seeds: a team moved up to a bye skips the first round and meets a different opponent", () => {
    const path = replayBracket({ ...base, seeds: [14, 12, 13, 11, 15, 16], rosterId: 14 })!;
    expect(path.bye).toBe(true);
    // Seed 1 now hosts the winner of 4 v 5, which is 15 (110) over 11 (100).
    expect(path.games.map((game) => [game.round, game.opponentRosterId, game.points, game.opponentPoints, game.result])).toEqual([[2, 15, 105, 95, "W"], [3, 12, null, null, "pending"]]);
  });
  it("reads a bracket Sleeper has already filled in, where advancing teams sit in the slot with no link", () => {
    const played: SleeperBracketGame[] = [
      { r: 1, m: 1, t1: 14, t2: 15 },
      { r: 1, m: 2, t1: 13, t2: 16 },
      { r: 2, m: 3, t1: 11, t2: 14 },
      { r: 2, m: 4, t1: 12, t2: 13 },
      { r: 2, m: 5, t1: 15, t2: 16, p: 5 },
      { r: 3, m: 6, t1: null, t2: null, t1_from: { w: 3 }, t2_from: { w: 4 }, p: 1 },
      { r: 3, m: 7, t1: null, t2: null, t1_from: { l: 3 }, t2_from: { l: 4 }, p: 3 },
    ];
    // 15 lost round one and plays only the fifth-place game, which is not on the winners path.
    const out = replayBracket({ ...base, bracket: played, seeds: actualSeeds, rosterId: 15 })!;
    expect(out.games.map((game) => [game.round, game.result])).toEqual([[1, "L"]]);
    // The bracket's own round count, so that round-one game is not mistaken for the final.
    expect(out.rounds).toBe(3);
    // Re-seeded, the round-two slot follows the winner of the replayed game, not the team Sleeper wrote there.
    const path = replayBracket({ ...base, bracket: played, seeds: [11, 12, 13, 15, 14, 16], rosterId: 14 })!;
    expect(path.games.map((game) => [game.round, game.opponentRosterId, game.result])).toEqual([[1, 15, "W"], [2, 11, "W"], [3, 12, "pending"]]);
  });
  it("shows a team outside the cut as having no games", () => {
    const path = replayBracket({ ...base, seeds: [11, 12, 13, 15, 16, 17, 14], rosterId: 14 })!;
    expect(path).toMatchObject({ games: [], madePlayoffs: false, champion: false });
  });
  it("gives up when the bracket was not seeded from these standings", () => {
    expect(replayBracket({ ...base, actualSeeds: [11, 12, 13, 14, 15, 99], seeds: actualSeeds, rosterId: 14 })).toBeNull();
  });
});

describe("loading a season", () => {
  const league = {
    id: "L", rankingField: "ppr", scoringSettings: undefined,
    standings: [1, 2, 3, 4].map((rosterId) => ({ rosterId, teamName: `Team ${rosterId}`, isUser: rosterId === 1 })),
    playoffs: { positionKnown: true },
  } as unknown as League;
  const players = Object.fromEntries(["q1", "q2", "q3", "q4", "bq"].map((id) => [id, { full_name: id.toUpperCase(), position: "K" }]));
  // Kickers, so nobody is top tier. Team 1 starts q1 and sits bq, a close call on paper that bq wins by a mile in week 2.
  const projections = (season: number, week: number): WeekProjections => ({
    season, week, asOf: "2026-10-01T00:00:00Z",
    players: new Map(Object.entries({ q1: 9, bq: 8, q2: 9.5, q3: 9.4, q4: 9.3 }).map(([id, pts]) => [id, { opponent: "BUF", stats: { pts_ppr: pts } }])),
  });
  const row = (rosterId: number, matchupId: number, starter: string, points: number, bench: Record<string, number> = {}): SleeperMatchupRow => ({
    roster_id: rosterId, matchup_id: matchupId, points, starters: [starter], players: [starter, ...Object.keys(bench)], players_points: { [starter]: points, ...bench },
  });
  const weeksData: Record<number, SleeperMatchupRow[]> = {
    1: [row(1, 1, "q1", 20, { bq: 5 }), row(2, 1, "q2", 10), row(3, 2, "q3", 15), row(4, 2, "q4", 12)],
    2: [row(1, 1, "q1", 4, { bq: 25 }), row(3, 1, "q3", 18), row(2, 2, "q2", 30), row(4, 2, "q4", 6)],
  };
  const options = {
    fetchTransactions: async () => [],
    fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 0 } }),
    fetchWeek: async (_id: string, week: number) => weeksData[week] ?? [],
    fetchBracket: async () => [{ r: 1, m: 1, t1: 2, t2: 3, p: 1 }] as SleeperBracketGame[],
    loadProjections: async (season: number, week: number) => projections(season, week),
    loadPlayers: async () => players,
  };

  it("finds the fixable week, the corrected record and seed, and stops the bracket at an unplayed week", async () => {
    const review = await loadSeasonReview(league, 2026, 3, 1, options);
    expect(review.missingWeeks).toEqual([]);
    expect(review.weeks.map((week) => [week.week, week.result, week.bestResult, week.cause])).toEqual([[1, "W", "W", null], [2, "L", "W", "fixable"]]);
    expect(review.weeks[1]!.moves).toEqual([{ kind: "start-sit", slot: "K", sit: { playerId: "q1", name: "Q1", position: "K", projected: 9, points: 4 }, start: { playerId: "bq", name: "BQ", position: "K", projected: 8, points: 25 }, gain: 21 }]);
    expect(review.weeks[1]!.pivotal).toBe("in");
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 1, seed: 3, seedClass: "out" });
    expect(review.outcome.corrected).toMatchObject({ wins: 2, losses: 0, seed: 1, seedClass: "in" });
    expect(review.verdict).toEqual({ label: "manager", losses: 1, fixable: 1, fixableByPickup: 0, pivotalLosses: 1, pivotalFixable: 1 });
    expect(review.totals).toMatchObject({ startSitLeft: 21, pickupsLeft: 0, winsLeft: 1, allPlay: { wins: 3, losses: 3, ties: 0 } });
    expect(review.outcome.actualBracket).toMatchObject({ madePlayoffs: false, games: [] });
    expect(review.outcome.correctedBracket).toMatchObject({ madePlayoffs: true, games: [{ round: 1, weeks: [3], result: "pending", points: null }] });
  });
  it("offers an unrostered player who projected higher, scored from his own stat line, and a claim this team could have outbid", async () => {
    // Week 1 only. fa projects over team 3's starter q3 and is on no roster; cl was won by team 4 for $5.
    const withPool = (season: number, week: number): WeekProjections => {
      const base = projections(season, week);
      base.players.set("fa", { opponent: "BUF", stats: { pts_ppr: 11 } });
      base.players.set("cl", { opponent: "BUF", stats: { pts_ppr: 12 } });
      return base;
    };
    const pool = { ...players, fa: { full_name: "FA", position: "K" }, cl: { full_name: "CL", position: "K" } };
    const week1 = [row(1, 1, "q1", 20), row(2, 1, "q2", 10), row(3, 2, "q3", 15), row(4, 2, "q4", 12, { cl: 30 })];
    const faab = { ...league, waivers: { type: "faab", budget: 100 } } as unknown as League;
    const base = {
      ...options,
      // Kickers are streaming slots; a one-slot flex league keeps the pickup in the counted column.
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async (_id: string, week: number) => (week === 1 ? week1 : []),
      loadProjections: async (season: number, week: number) => withPool(season, week),
      loadPlayers: async () => pool,
      loadPlayerWeeks: async (playerId: string) => (playerId === "fa" ? [{ week: 1, stats: { pts_ppr: 22 } }] : []),
      fetchTransactions: async (_id: string, week: number) => (week === 1 ? [{ type: "waiver", status: "complete", roster_ids: [4], adds: { cl: 4 }, settings: { waiver_bid: 5 } }] : []),
    };
    const review = await loadSeasonReview(faab, 2026, 2, 3, base);
    const week = review.weeks[0]!;
    // Both are kickers, so they are listed as streaming and stay out of the totals.
    expect(week.pickup).toBeNull();
    expect(week.streaming).toEqual([{
      kind: "claim", slot: "K", bid: 5, budgetLeft: 100, gain: 15,
      add: { playerId: "cl", name: "CL", position: "K", projected: 12, points: 30 },
      over: { playerId: "q3", name: "Q3", position: "K", projected: 9.4, points: 15 },
    }]);
    expect(week.pickupPoints).toBe(week.bestPoints);
    expect(review.totals.pickupsLeft).toBe(0);
    expect(review.waiversIncomplete).toBe(false);
    // A player someone else won and then traded to this team that week is already theirs, not a pickup.
    const tradedIn = [row(1, 1, "q1", 20), row(2, 1, "q2", 10), row(3, 2, "q3", 15, { cl: 30 }), row(4, 2, "q4", 12)];
    const owned = await loadSeasonReview(faab, 2026, 2, 3, { ...base, fetchWeek: async (_id: string, week: number) => (week === 1 ? tradedIn : []) });
    expect(owned.weeks[0]!.streaming.map((pickup) => pickup.add.playerId)).not.toContain("cl");
    // Bids placed before the league's first scoring week still count against the budget.
    const asked: number[] = [];
    const late = await loadSeasonReview(faab, 2026, 3, 3, {
      ...base,
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { start_week: 2, playoff_week_start: 4, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async (_id: string, week: number) => (week === 2 ? week1 : []),
      loadPlayerWeeks: async (playerId: string) => (playerId === "fa" ? [{ week: 2, stats: { pts_ppr: 22 } }] : []),
      fetchTransactions: async (_id: string, week: number) => {
        asked.push(week);
        if (week === 1) return [{ type: "waiver", status: "complete", roster_ids: [3], settings: { waiver_bid: 97 } }];
        return week === 2 ? [{ type: "waiver", status: "complete", roster_ids: [4], adds: { cl: 4 }, settings: { waiver_bid: 5 } }] : [];
      },
    });
    expect(asked.sort()).toEqual([1, 2]);
    // $3 left cannot beat a $5 bid, so only the free agent is on offer.
    expect(late.weeks[0]!.streaming.map((pickup) => pickup.kind)).toEqual(["free-agent"]);
    // A week of bids that failed to load leaves every budget unknown: no claims, and the review says so.
    const broken = await loadSeasonReview(faab, 2026, 2, 3, { ...base, fetchTransactions: async () => { throw new Error("down"); } });
    expect(broken.waiversIncomplete).toBe(true);
    expect(broken.weeks[0]!.streaming.map((pickup) => pickup.kind)).toEqual(["free-agent"]);
    // So does a pickup whose stat line could not be read.
    const noStats = await loadSeasonReview(league, 2026, 2, 3, { ...base, loadPlayerWeeks: async () => { throw new Error("down"); } });
    expect(noStats.waiversIncomplete).toBe(true);
    expect(noStats.weeks[0]!.streaming).toEqual([]);
    // In a rolling-priority league there are no bids to compare, so only the free agent is on offer.
    const rolling = await loadSeasonReview(league, 2026, 2, 3, base);
    expect(rolling.weeks[0]!.streaming).toEqual([expect.objectContaining({ kind: "free-agent", bid: null, budgetLeft: null, gain: 7, add: expect.objectContaining({ playerId: "fa", points: 22 }) })]);
  });
  it("fills two empty slots of the same kind one at a time, and scores a free-agent kicker on exact field-goal yardage", async () => {
    // Team 3 left both kicker slots empty with one kicker on the bench; fa is on no roster.
    const pool = { ...players, fa: { full_name: "FA", position: "K" } };
    const empty: SleeperMatchupRow = { roster_id: 3, matchup_id: 2, points: 0, starters: ["0", "0"], players: ["q3"], players_points: { q3: 15 } };
    const scoring = { ...league, scoringSettings: { fgm_yds: 0.1, xpm: 1 } } as unknown as League;
    const review = await loadSeasonReview(scoring, 2026, 2, 3, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["K", "K", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async (_id: string, week: number) => (week === 1 ? [row(1, 1, "q1", 20), row(2, 1, "q2", 10), empty, row(4, 2, "q4", 12)] : []),
      loadProjections: async (season: number, week: number) => {
        const base = projections(season, week);
        base.players.set("fa", { opponent: "BUF", stats: { pts_ppr: 8.5 } });
        return base;
      },
      loadPlayers: async () => pool,
      // One 51-yard field goal and an extra point: 5.1 + 1, where the distance-bucket estimate would give 5.5 + 1.
      loadPlayerWeeks: async () => [{ week: 1, stats: { fgm: 1, fgm_50_59: 1, fgm_yds: 51, xpm: 1 } }],
    });
    const week = review.weeks[0]!;
    expect(week.moves.map((move) => move.start.playerId)).toEqual(["q3"]);
    // The bench kicker took one empty slot, so the free agent is offered for the other, not over him.
    expect(week.streaming).toMatchObject([{ kind: "free-agent", add: { playerId: "fa", points: 6.1 }, over: { name: "Empty slot" }, gain: 6.1 }]);
  });
  it.each([true, false])("requires a complete schedule to confirm a bye (complete=%s)", async (complete) => {
    const games = Array.from({ length: complete ? 18 : 17 }, (_, i) => ({
      home: "DAL", away: "PHI", week: i + 1,
    })).filter((game) => game.week !== 10);
    const review = await loadSeasonReview(league, 2025, 11, 1, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { playoff_week_start: 15 } }),
      fetchSchedule: async () => games,
      fetchWeek: async () => [row(1, 1, "q1", 0, { bq: 20 }), row(2, 1, "q2", 10)],
      loadProjections: async (season, week) => {
        const data = projections(season, week);
        if (week === 10) {
          data.players.delete("q1");
          data.unscheduledTeams = { q1: "DAL" };
        }
        return data;
      },
      loadPlayerWeeks: async () => [],
    });
    expect(review.weeks.find((game) => game.week === 10)?.bestResult).toBe(complete ? "W" : "L");
  });
  it("uses the historical status for the exact week and never infers inactivity from a DNP", async () => {
    const calls: string[] = [];
    const review = await loadSeasonReview(league, 2026, 3, 1, {
      ...options,
      loadProjections: async (season, week) => {
        const data = projections(season, week);
        data.players.delete("q1");
        return data;
      },
      fetchWeek: async () => weeksData[2]!,
      loadPlayerWeeks: async (id) => {
        calls.push(id);
        return [{ week: 1, status: "Out", stats: {} }, { week: 2, status: "DNP", stats: {} }];
      },
    });
    expect(calls).toEqual(["q1"]);
    expect(review.weeks[0]).toMatchObject({ cause: "fixable", moves: [{ kind: "inactive" }] });
    expect(review.weeks[1]).toMatchObject({ cause: "unknown", moves: [], bestResult: "L" });
    expect(review.verdict.label).toBe("incomplete");
  });
  it("spends the bid of a counted claim, so later claims must fit what is left", async () => {
    // Team 3 starts an inactive receiver both weeks. Team 4 wins a receiver for $60 each week; with $100 only one fits.
    const pool = { ...players, x3: { full_name: "X3", position: "WR" }, c1: { full_name: "C1", position: "WR" }, c2: { full_name: "C2", position: "WR" }, w1: { full_name: "W1", position: "WR" }, w2: { full_name: "W2", position: "WR" }, w4: { full_name: "W4", position: "WR" } };
    const wr = (rosterId: number, matchupId: number, starter: string, points: number, bench: Record<string, number> = {}): SleeperMatchupRow => ({
      roster_id: rosterId, matchup_id: matchupId, points, starters: [starter], players: [starter, ...Object.keys(bench)], players_points: { [starter]: points, ...bench },
    });
    const review = await loadSeasonReview({ ...league, waivers: { type: "faab", budget: 100 } } as unknown as League, 2026, 3, 3, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_week_start: 9, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async (_id: string, week: number) => [wr(1, 1, "w1", 20), wr(2, 1, "w2", 10), wr(3, 2, "x3", 0), wr(4, 2, "w4", 12, week === 1 ? { c1: 30 } : { c1: 5, c2: 30 })],
      // x3 has no projection (inactive); the claimed receivers do, c2 only from the week he is claimed.
      loadProjections: async (season: number, week: number) => ({
        season, week, asOf: "2026-10-01T00:00:00Z",
        players: new Map(Object.entries({ w1: 15, w2: 15, w4: 15, c1: 10, ...(week === 2 ? { c2: 10 } : {}) }).map(([id, pts]) => [id, { opponent: "BUF", stats: { pts_ppr: pts } }])),
      }),
      loadPlayers: async () => pool,
      loadPlayerWeeks: async () => [1, 2].map((week) => ({ week, status: "inactive", stats: {} })),
      fetchTransactions: async (_id: string, week: number) => [{ type: "waiver", status: "complete", roster_ids: [4], adds: { [week === 1 ? "c1" : "c2"]: 4 }, settings: { waiver_bid: 60 } }],
    });
    expect(review.weeks.map((week) => week.pickup && [week.pickup.add.playerId, week.pickup.bid, week.pickup.budgetLeft])).toEqual([["c1", 60, 100], null]);
    expect(review.totals.pickupsLeft).toBe(35);
  });
  it("reports a week it could not load instead of scoring it as zero", async () => {
    const review = await loadSeasonReview(league, 2026, 3, 1, { ...options, fetchWeek: async (_id: string, week: number) => { if (week === 2) throw new Error("down"); return weeksData[week]!; } });
    expect(review.missingWeeks).toEqual([2]);
    expect(review.weeks.map((week) => week.week)).toEqual([1]);
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 0 });
  });
  it("judges a two-week round on the combined score, not leg by leg", async () => {
    // Seeds after two weeks: 3 (2-0), then 2. They meet over weeks 3 and 4.
    const twoWeek = {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 2 } }),
      fetchBracket: async () => [{ r: 1, m: 1, t1: 3, t2: 2, p: 1 }] as SleeperBracketGame[],
    };
    const legs = (second: [number, number]) => async (_id: string, week: number) => {
      if (week === 3) return [row(2, 1, "q2", 10), row(3, 1, "q3", 20), row(1, 2, "q1", 5), row(4, 2, "q4", 5)];
      if (week === 4) return [row(2, 1, "q2", second[0]), row(3, 1, "q3", second[1]), row(1, 2, "q1", 5), row(4, 2, "q4", 5)];
      return weeksData[week] ?? [];
    };
    // Loses the first leg by 10, wins the second by 25: the round is won, so the only loss is week 1.
    const won = await loadSeasonReview(league, 2026, 5, 2, { ...twoWeek, fetchWeek: legs([40, 15]) });
    expect(won.outcome.actualBracket!.games).toMatchObject([{ weeks: [3, 4], result: "W", points: 50, opponentPoints: 35 }]);
    expect(won.weeks.filter((week) => week.stage === "playoff").map((week) => [week.week, week.result, week.cause])).toEqual([[3, "L", null], [4, "W", null]]);
    expect(won.verdict).toMatchObject({ losses: 1, pivotalLosses: 0 });
    // Wins the second leg by too little: one playoff loss, carried by the last leg.
    const lost = await loadSeasonReview(league, 2026, 5, 2, { ...twoWeek, fetchWeek: legs([30, 25]) });
    expect(lost.outcome.actualBracket!.games).toMatchObject([{ result: "L", points: 40, opponentPoints: 45 }]);
    expect(lost.weeks.filter((week) => week.stage === "playoff").map((week) => [week.week, week.cause !== null])).toEqual([[3, false], [4, true]]);
    expect(lost.verdict).toMatchObject({ losses: 2, pivotalLosses: 1 });
    // Points against projection in losses cover both legs of the lost round: week 1 (+0.5), week 3 (+0.5), week 4 (+20.5).
    expect(lost.totals.lineupVsProjectionInLosses).toBe(21.5);
    // With the second leg still to play, the lost first leg is not a loss yet.
    const pending = await loadSeasonReview(league, 2026, 4, 2, { ...twoWeek, fetchWeek: legs([30, 25]) });
    expect(pending.verdict).toMatchObject({ losses: 1, pivotalLosses: 0 });
  });
  it("counts weeks on the regular-season calendar once the NFL postseason restarts the week number", () => {
    expect(reviewCurrentWeek({ week: 9, seasonType: "regular" })).toBe(9);
    expect(reviewCurrentWeek({ week: 1, seasonType: "post" })).toBe(19);
    expect(reviewCurrentWeek({ week: 3, seasonType: "pre" })).toBe(1);
    expect(reviewCurrentWeek({ week: 1, seasonType: "off" })).toBe(1);
  });
  it("counts every played week as regular season when playoffs are off, and skips late weeks nobody played", async () => {
    const noPlayoffs = {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { playoff_week_start: 0, playoff_teams: 0 } }),
      // Weeks 1, 2 and 15 were played; 16 came back empty. Weeks 3-14 failed to load.
      fetchWeek: async (_id: string, week: number) => {
        if (week === 15) return weeksData[2]!;
        if (week === 16) return [];
        if (week > 2) throw new Error("down");
        return weeksData[week]!;
      },
    };
    const review = await loadSeasonReview(league, 2026, 17, 1, noPlayoffs);
    expect(review.weeks.map((week) => [week.week, week.stage])).toEqual([[1, "regular"], [2, "regular"], [15, "regular"]]);
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 2 });
    expect(review.outcome.bracketReason).toBe("no-playoffs");
    // The empty late week is not reported as a failed load; an empty early week still is.
    expect(review.missingWeeks).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
  });
  it("treats the median as a second game each week in a median league", async () => {
    const median = { ...options, fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { league_average_match: 1, playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 0 } }) };
    const review = await loadSeasonReview(league, 2026, 3, 1, median);
    // Week 1: 20 beats the opponent and the median (13.5). Week 2: 4 loses to both (opponent 18, median 12); bq's 25 wins both.
    expect(review.weeks.map((week) => [week.result, week.medianPoints, week.medianResult, week.bestMedianResult, week.cause, week.medianCause])).toEqual([
      ["W", 13.5, "W", "W", null, null],
      ["L", 12, "L", "W", "fixable", "fixable"],
    ]);
    // Two games lost that week, both fixable, and both wins are on the table.
    expect(review.verdict).toEqual({ label: "manager", losses: 2, fixable: 2, fixableByPickup: 0, pivotalLosses: 2, pivotalFixable: 2 });
    expect(review.totals).toMatchObject({ winsLeft: 2, causes: { fixable: 2 }, lineupVsProjectionInLosses: -5 });
    expect(review.outcome.actual).toMatchObject({ wins: 2, losses: 2 });
    expect(review.outcome.corrected).toMatchObject({ wins: 4, losses: 0 });
    // A median game lost with nothing better on the bench gets one of the other causes, like any loss.
    const other = await loadSeasonReview(league, 2026, 3, 4, median);
    expect(other.weeks.map((week) => [week.result, week.medianResult, week.medianCause !== null && week.medianCause !== "fixable"])).toEqual([["L", "L", true], ["L", "L", true]]);
    expect(other.verdict).toMatchObject({ losses: 4, fixable: 0 });
  });
  it("counts a zero he was projected for as a game played when averaging a player's season", async () => {
    // Receivers, where the top 18 by season points per game are protected. w1 scores 30, 0, 0, 30, 30 and
    // twenty others score 20 every week: he averages 18 with the zeros counted (not top 18), 30 without (first).
    const others = Array.from({ length: 20 }, (_, i) => `f${i + 1}`);
    const pool = Object.fromEntries(["w1", "bw", ...others].map((id) => [id, { full_name: id.toUpperCase(), position: "WR" }]));
    const w1Scores: Record<number, number> = { 1: 30, 2: 0, 3: 0, 4: 30, 5: 30, 6: 2 };
    const team = (rosterId: number, matchupId: number, ids: string[]): SleeperMatchupRow => ({
      roster_id: rosterId, matchup_id: matchupId, points: 20, starters: [ids[0]!], players: ids, players_points: Object.fromEntries(ids.map((id) => [id, 20])),
    });
    const review = await loadSeasonReview(league, 2026, 7, 1, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_week_start: 9, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async (_id: string, week: number) => [
        { roster_id: 1, matchup_id: 1, points: w1Scores[week]!, starters: ["w1"], players: ["w1", "bw"], players_points: { w1: w1Scores[week]!, bw: week === 6 ? 25 : 0 } },
        team(2, 1, others.slice(0, 7)), team(3, 2, others.slice(7, 14)), team(4, 2, others.slice(14)),
      ],
      // Never top 18 by projection, so only the season average could protect him.
      loadProjections: async (season: number, week: number) => ({
        season, week, asOf: "2026-10-01T00:00:00Z",
        players: new Map([["w1", 8], ["bw", 7.5], ...others.map((id) => [id, 10] as [string, number])].map(([id, pts]) => [id as string, { opponent: "BUF", stats: { pts_ppr: pts as number } }])),
      }),
      loadPlayers: async () => pool,
    });
    // Week 6: w1 scores 2 and the bench receiver 25. The swap is offered because w1 is not protected.
    expect(review.weeks[5]!.moves.map((move) => [move.sit.playerId, move.start.playerId])).toEqual([["w1", "bw"]]);
    expect(review.weeks[5]!.cause).toBe("fixable");
  });
  it("finds a median loss pivotal even though a higher score lifts the median", async () => {
    // 80 beats its opponent (70) but not the median (85). Scoring 85.01 would lift the median to 87.5 and still lose;
    // it takes more than 90 to clear it, which reaches second place and a playoff spot.
    const review = await loadSeasonReview(league, 2026, 2, 1, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["K", "BN"], settings: { league_average_match: 1, playoff_week_start: 3, playoff_teams: 2, playoff_round_type: 0 } }),
      fetchWeek: async () => [row(1, 1, "q1", 80, { bq: 91 }), row(2, 1, "q2", 70), row(3, 2, "q3", 100), row(4, 2, "q4", 90)],
    });
    expect(review.outcome.actual).toMatchObject({ seed: 3, seedClass: "out" });
    expect(review.weeks[0]).toMatchObject({ result: "W", medianResult: "L", medianCause: "fixable", pivotal: "in" });
  });
  it("reports a week with a team's score missing instead of counting it as zero", async () => {
    const review = await loadSeasonReview(league, 2026, 3, 1, {
      ...options,
      fetchWeek: async (_id: string, week: number) => (week === 2 ? weeksData[2]!.map((entry) => (entry.roster_id === 3 ? { ...entry, points: undefined } : entry)) : weeksData[week]!),
    });
    expect(review.missingWeeks).toEqual([2]);
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 0 });
  });
  it("leaves the bracket out for a league with divisions", async () => {
    const review = await loadSeasonReview({ ...league, playoffs: { positionKnown: false } } as unknown as League, 2026, 3, 1, options);
    expect(review.outcome.bracketReason).toBe("divisions");
    // Who makes the playoffs is unknown there, so no loss is called pivotal.
    expect(review.weeks.map((week) => week.pivotal)).toEqual([null, null]);
    expect(review.verdict).toMatchObject({ losses: 1, pivotalLosses: 0 });
    expect(review.outcome.correctedBracket).toBeNull();
  });
  it("refuses a team that is not in the league", async () => {
    await expect(loadSeasonReview(league, 2026, 3, 9, options)).rejects.toThrow("not in this league");
  });
});
