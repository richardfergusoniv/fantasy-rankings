import { describe, expect, it } from "vitest";
import { waiverWindow, type SleeperWaiverTransaction } from "./review-waivers.js";
import { loadSeasonReview, standingsFrom, type SeasonReviewOptions } from "./season-review.js";

const win = (winner: number, id: string, bid?: number): SleeperWaiverTransaction => ({
  type: "waiver", status: "complete", roster_ids: [winner], adds: { [id]: winner }, settings: { waiver_bid: bid },
});

describe("weekly waiver access", () => {
  const base = {
    week: 2, rosterId: 1, budget: null, spent: 0, mode: "rolling", lastPriorityUsed: 0, reverseOrder: [],
    history: new Map([[1, [win(2, "first")]], [2, [win(2, "second")]]]),
  };
  it("reconstructs priority from wins and spends it, ignoring today's queue", () => {
    expect(waiverWindow(base).claims.get("second")?.priority).toBe("rolling");
    expect(waiverWindow({ ...base, lastPriorityUsed: 1 }).claims.size).toBe(0);
    expect(waiverWindow({ ...base, week: 1 }).claims.size).toBe(0);
    expect(waiverWindow({ ...base, mode: "reverse_standings", reverseOrder: [1, 2] }).claims.size).toBe(1);
    expect(waiverWindow({ ...base, mode: "reverse_standings", reverseOrder: [2, 1] }).claims.size).toBe(0);
  });
  it("reserves real bids and outgoing trade dollars and rejects missing bid amounts", () => {
    const args = { ...base, mode: "faab", budget: 100 };
    expect(waiverWindow(args).claims.size).toBe(0);
    const history = new Map<number, SleeperWaiverTransaction[]>([
      [1, [win(1, "first", 5)]], [2, [win(2, "second", 40), win(1, "mine", 5)]],
      [3, [{ type: "trade", status: "complete", waiver_budget: [{ sender: 1, amount: 40 }] }]],
    ]);
    expect(waiverWindow({ ...args, history, spent: 9 }).claims.get("second")).toMatchObject({ bid: 40, budgetLeft: 86 });
    expect(waiverWindow({ ...args, history, spent: 10 }).claims.size).toBe(0);
  });
});

describe("season waiver replay", () => {
  const league = {
    id: "L", rankingField: "ppr", standings: [1, 2, 3, 4].map((rosterId) => ({ rosterId, teamName: String(rosterId), isUser: rosterId === 1 })),
  } as Parameters<typeof loadSeasonReview>[0];
  const stars = Array.from({ length: 18 }, (_, i) => `star${i}`);
  const row = (roster_id: number, matchup_id: number, player: string, points: number, bench: Record<string, number> = {}) => ({
    roster_id, matchup_id, points, starters: [player], players: [player, ...Object.keys(bench)], players_points: { [player]: points, ...bench },
  });
  const options: SeasonReviewOptions = {
    fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2 } }),
    fetchBracket: async () => [{ r: 1, m: 1, t1: 3, t2: 2, p: 1 }],
    fetchTransactions: async () => [],
    fetchWeek: async (_, week) => [
      week === 1 ? row(1, 1, "ace", 17, { depth: 0 }) : row(1, 1, "depth", 5, { ace: 0 }),
      row(2, 1, "opponent", 12),
      row(3, 2, "leader", 14, Object.fromEntries(stars.map((id) => [id, 0]))),
      row(4, 2, "last", 8, week > 1 ? { breakout: 24, decoy: 6 } : {}),
    ],
    loadPlayers: async () => Object.fromEntries([...stars, "ace", "depth", "opponent", "leader", "last", "breakout", "decoy"]
      .map((id) => [id, { position: "WR", full_name: id }])),
    loadPlayerWeeks: async () => [],
    loadProjections: async (season, week) => ({
      season, week, asOf: "",
      players: new Map(Object.entries({
        ...Object.fromEntries(stars.map((id) => [id, 18])), ace: week === 1 ? 20 : 0, depth: 4,
        opponent: 13, leader: 11, last: 12, breakout: week === 1 ? 9 : 13, decoy: 14,
      }).map(([id, pts_ppr]) => [id, { opponent: "BUF", stats: { pts_ppr } }])),
    }),
  };
  it("stashes a plausible free agent, nets later starts against the drop, reseeds and wins the final", async () => {
    const review = await loadSeasonReview(league, 2026, 4, 1, options);
    expect(review.weeks[0]!.pickup).toMatchObject({
      add: { playerId: "breakout", projected: 9 }, drop: { playerId: "depth" }, gain: 38, dropPointsLost: 10,
      starts: [{ week: 2, gain: 24 }, { week: 3, gain: 24 }],
    });
    expect(review.weeks.map((week) => week.pickupPoints)).toEqual([17, 24, 24]);
    expect(review.weeks[1]!.retainedStarts).toMatchObject([{ acquiredWeek: 1, player: { name: "breakout" } }]);
    expect(review.totals).toMatchObject({ pickupsLeft: 19, winsLeft: 1 });
    expect(review.outcome.actual.seedClass).toBe("out");
    expect(review.outcome.corrected).toMatchObject({ seed: 1, wins: 2 });
    expect(review.outcome.correctedBracket).toMatchObject({ champion: true, games: [{ points: 24 }] });
  });
  const closeGame = (depthPoints: number): SeasonReviewOptions => ({
    ...options,
    fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_teams: 0 } }),
    fetchWeek: async (id, week) => {
      const rows = await options.fetchWeek!(id, week);
      if (week === 2) rows[0] = row(1, 1, "depth", depthPoints, { ace: 0 });
      if (week === 3) {
        rows[1] = row(2, 1, "opponent", 80);
        rows[3] = row(4, 2, "last", 8, { breakout: 2, decoy: 75 });
      }
      return rows;
    },
  });
  const standings = Array.from({ length: 12 }, (_, i) => ({ rosterId: i + 1, teamName: String(i + 1), isUser: i === 0 }));
  const playoffReplay = (divisions = 0) => loadSeasonReview({ ...league, standings } as typeof league, 2026, 4, 1, {
    ...options,
    fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_week_start: 3, playoff_teams: 2, divisions } }),
    fetchBracket: async () => [{ r: 1, m: 1, t1: 3, t2: 1, p: 1 }],
    fetchWeek: async (_, week) => [
      week === 1 ? row(1, 1, "ace", 20, { depth: 0 }) : row(1, 1, "depth", week === 2 ? 5 : 25, { ace: 0 }),
      row(2, week === 3 ? 2 : 1, "opponent", 4),
      row(3, week === 3 ? 1 : 2, "leader", week === 3 ? 13 : 14, Object.fromEntries(stars.map((id) => [id, 0]))),
      row(4, 2, "last", 10, week > 1 ? { breakout: week === 2 ? 13 : 0, decoy: 0 } : { decoy: 0 }),
      ...standings.slice(4).map(({ rosterId }) => row(rosterId, Math.ceil(rosterId / 2), String(rosterId), 10)),
    ],
  });
  it("keeps the championship over a higher seed at the same win percentage", async () => {
    const review = await playoffReplay();
    expect(review.outcome.actual).toMatchObject({ wins: 2, losses: 0, seed: 2 });
    expect(review.outcome.actualBracket).toMatchObject({ champion: true, games: [{ points: 25, opponentPoints: 13 }] });
    expect(review.outcome.correctedBracket).toEqual(review.outcome.actualBracket);
    expect(review.outcome.corrected).toEqual(review.outcome.actual);
    expect(review.weeks[0]!.pickup).toBeNull();
  });
  it("uses the regular season alone when divisions prevent bracket replay", async () => {
    const review = await playoffReplay(2);
    expect(review.outcome).toMatchObject({ bracketReason: "divisions", correctedBracket: null, corrected: { wins: 2, seed: 1 } });
    expect(review.weeks[0]!.pickup).toMatchObject({ gain: 8 });
  });
  it("ranks equal percentages across unequal games by points before lower percentages", () => {
    const table = standingsFrom([
      { week: 1, scores: new Map([[1, 5], [2, 5], [3, 10], [4, 0]]), pairs: [[1, 2], [3, 4]] },
      { week: 2, scores: new Map([[3, 0], [4, 1]]), pairs: [[3, 4]] },
      { week: 3, scores: new Map([[4, 100], [5, 101]]), pairs: [[4, 5]] },
    ], [1, 2, 3, 4, 5], 2, false);
    expect(table.map(({ rosterId }) => rosterId)).toEqual([5, 3, 1, 2, 4]);
  });
  // A week-one stash turns a 5–12 loss into a 13–12 win, then costs
  // a 14–14 tie each week the dropped starter would have played.
  const replayTies = (weeks: number, median = false) => {
    return loadSeasonReview({ ...league, standings } as typeof league, 2026, weeks + 1, 1, {
      ...options,
      fetchLeague: async () => ({ roster_positions: ["WR", "BN"], settings: { playoff_teams: 0, league_average_match: Number(median) } }),
      fetchWeek: async (_, week) => [
        week === 1 ? row(1, 1, "ace", 20, { depth: 0 }) : row(1, 1, "depth", week === 2 ? 5 : 14, { ace: 0 }),
        row(2, 1, "opponent", week <= 2 ? 12 : 14),
        row(3, 2, "leader", 10, Object.fromEntries(stars.map((id) => [id, 0]))),
        row(4, 2, "last", 10, week > 1 ? { breakout: week === 2 ? 13 : 0 } : {}),
        ...standings.slice(4).map(({ rosterId }) => row(rosterId, Math.ceil(rosterId / 2), String(rosterId), median ? 13.5 : 10)),
      ],
      loadProjections: async (season, week) => {
        const projections = await options.loadProjections!(season, week);
        projections.players.delete("decoy");
        return projections;
      },
    });
  };
  it("rejects two wins and three losses over one win, one loss and three ties", async () => {
    const review = await replayTies(5);
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 1, ties: 3, pointsFor: 67, seed: 1 });
    expect(review.outcome.corrected).toEqual(review.outcome.actual);
    expect(review.weeks[0]!.pickup).toBeNull();
  });
  it("rejects a worse seed at equal win percentage", async () => {
    const review = await replayTies(4);
    expect(review.outcome.actual).toMatchObject({ wins: 1, losses: 1, ties: 2, seed: 1 });
    expect(review.weeks[0]!.pickup).toBeNull();
  });
  it("counts median games when a head-to-head improvement would lower win percentage", async () => {
    const review = await replayTies(3, true);
    expect(review.outcome.actual).toMatchObject({ wins: 3, losses: 2, ties: 1 });
    expect(review.weeks[0]!.pickup).toBeNull();
  });
  it("accepts a genuine win percentage gain despite losing a tie and six points", async () => {
    const review = await replayTies(3);
    expect(review.weeks[0]!.pickup).toMatchObject({ gain: -6 });
    expect(review.outcome.corrected).toMatchObject({ wins: 2, losses: 1, ties: 0, seed: 1 });
  });
  it("prefers flipping a loss over piling up more points in a blowout", async () => {
    const review = await loadSeasonReview(league, 2026, 4, 1, closeGame(5));
    expect(review.weeks[0]!.pickup?.add.playerId).toBe("breakout");
    expect(review.totals.winsLeft).toBe(1);
  });
  it("rejects a high-scoring stash if dropping the starter costs an uncompensated win", async () => {
    const base = closeGame(17);
    const review = await loadSeasonReview(league, 2026, 4, 1, {
      ...base,
      loadProjections: async (season, week) => {
        const projections = await base.loadProjections!(season, week);
        projections.players.delete("breakout");
        return projections;
      },
    });
    expect(review.weeks[0]!.pickup).toBeNull();
    expect(review.weeks[1]!.pickupResult).toBe("W");
    expect(review.outcome.corrected.wins).toBe(review.outcome.actual.wins);
  });
  it("does not infer a stash from a later breakout or count an uncertain free agent", async () => {
    const review = await loadSeasonReview(league, 2026, 4, 1, {
      ...options,
      loadProjections: async (season, week) => {
        const projections = await options.loadProjections!(season, week);
        if (week === 1) projections.players.delete("breakout");
        return projections;
      },
      fetchTransactions: async () => [{ type: "free_agent", status: "complete", drops: { decoy: 2 } }],
    });
    expect(review.weeks.every((week) => !week.pickup)).toBe(true);
    expect(review.outcome.corrected).toMatchObject(review.outcome.actual);
  });
  it("rejects a trade-dependent drop and protects the original starter", async () => {
    const review = await loadSeasonReview(league, 2026, 4, 1, {
      ...options, fetchTransactions: async (_, week) => week === 2
        ? [{ type: "trade", status: "complete", roster_ids: [1, 2], drops: { depth: 1 } }] : [],
    });
    expect(review.weeks.every((week) => !week.pickup)).toBe(true);
  });
});
