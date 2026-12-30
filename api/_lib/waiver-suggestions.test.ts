import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gradeWaiverLeagues, scoreWaiverSuggestions, waiverBidsFor, waiverCacheFor } from "./waiver-suggestions.js";
import { BUILTIN_SCORING_WEIGHTS } from "./scoring/weights.js";
import { leagueSchema } from "./dashboard-schemas.js";
import { baseDashboard } from "./test-fixtures.js";

// The shared fixtures hold games on 2026-11-15; pin "now" before kickoff so the lineup
// optimizer doesn't lock them as already started once that date has passed.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-14T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

function gradedLeague() {
  const dashboard = baseDashboard();
  // A free agent who would start and outscore the lineup, so he grades above Pass.
  for (const row of dashboard.rankings) if (row.playerId === "fa1") row.leagueProjection = 40;
  const league = dashboard.leagues.find((row) => row.id === "lg1")!;
  for (const row of league.tradeWaiverPool) if (row.playerId === "fa1") row.projection = 40;
  return { dashboard, league };
}

describe("waiverCacheFor", () => {
  it("returns priority-note grades for a rolling league and no dollar bids", () => {
    const { dashboard, league } = gradedLeague();
    const rolling = { ...league, waivers: { type: "rolling" as const, budget: null, remaining: null, position: 2, teams: 14 } };
    const { bids, grades } = waiverCacheFor(dashboard, rolling, BUILTIN_SCORING_WEIGHTS);
    expect(bids).toEqual([]);
    const fa = grades.find((row) => row.playerId === "fa1");
    expect(fa).toBeDefined();
    expect(["Must add", "Add", "Watch"]).toContain(fa!.label);
    expect(typeof fa!.score).toBe("number");
    expect(fa!.bid?.kind).toBe("priority");
    expect(fa!.bid?.note).toContain("waiver priority 2 of 14");
    expect(fa!.bid?.low).toBeUndefined();
    expect(fa!.bid?.high).toBeUndefined();
  });

  it("returns dollar-bid grades for a FAAB league and unchanged waiverBids", () => {
    const { dashboard, league } = gradedLeague();
    const faab = { ...league, waivers: { type: "faab" as const, budget: 100, remaining: 90, position: null, teams: 12 } };
    const { bids, grades } = waiverCacheFor(dashboard, faab, BUILTIN_SCORING_WEIGHTS);
    expect(bids).toEqual(waiverBidsFor(dashboard, faab, BUILTIN_SCORING_WEIGHTS));
    expect(bids.length).toBeGreaterThan(0);
    const fa = grades.find((row) => row.playerId === "fa1");
    expect(fa?.bid?.kind).toBe("faab");
    expect(fa?.bid?.low).toBeGreaterThanOrEqual(1);
    expect(fa?.bid?.high).toBeLessThanOrEqual(90);
    for (const grade of grades) {
      expect(grade.dropCandidate === null || typeof grade.dropCandidate.value === "number").toBe(true);
    }
  });

  it("grades a dynasty league on dynasty values: drop pairing and shown value", () => {
    const { dashboard, league } = gradedLeague();
    const devAsset = {
      playerId: "p-dev", name: "Dev Stash", team: "BUF", position: "WR",
      lineupSlot: null, isStarter: false, rank: 60, projection: 3,
      projectionSource: "vegas" as const, actual: null, gamePhase: "pregame" as const,
      gameTime: null, gamePeriod: null, gameClockSeconds: null,
      opponent: "MIA", isAway: false, isBye: false, injuryStatus: null,
      defenseComponents: null, projectionComponents: null,
    };
    league.bench = [
      ...league.bench,
      devAsset,
      { ...devAsset, playerId: "p-vet", name: "Aging Vet", projection: 1 },
    ];
    league.rosteredPlayerIds = [...league.rosteredPlayerIds, "p-dev", "p-vet"];
    const row = (formatKey: string, playerId: string, value: number) => ({
      formatKey, playerId, name: playerId, team: "BUF", position: "WR" as const,
      overallRank: 50, positionRank: 20, value, trend30Day: 0, isRookie: false,
    });
    dashboard.seasonLongRankings.push(
      // p-dev: cheap on the redraft board, valuable in dynasty. p-vet: the reverse.
      row("redraft-1qb-12t-1ppr", "p-dev", 100),
      row("redraft-1qb-12t-1ppr", "p-vet", 4_000),
      row("dynasty-1qb-12t-1ppr", "p-dev", 6_000),
      row("dynasty-1qb-12t-1ppr", "p-vet", 500),
    );
    const { grades } = waiverCacheFor(dashboard, league, BUILTIN_SCORING_WEIGHTS);
    const fa = grades.find((gradeRow) => gradeRow.playerId === "fa1");
    expect(fa).toBeDefined();
    // The redraft board would pair the dev stash (100); dynasty pairs the vet,
    // and the value carried on the grade is his dynasty value.
    expect(fa!.dropCandidate?.playerId).toBe("p-vet");
    expect(fa!.dropCandidate?.value).toBe(500);
  });

  it("excludes Pass rows from grades", () => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues.find((row) => row.id === "lg1")!;
    const { grades } = waiverCacheFor(dashboard, league, BUILTIN_SCORING_WEIGHTS);
    expect(grades.every((row) => row.label !== "Pass" as string)).toBe(true);
  });

  it("returns empty grades for an empty pool", () => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues.find((row) => row.id === "lg1")!;
    // Pool falls back to unrostered rankings rows; empty both sources.
    dashboard.rankings = dashboard.rankings.filter((row) => row.playerId === "p1");
    const { grades, bids } = waiverCacheFor(dashboard, { ...league, tradeWaiverPool: [] }, BUILTIN_SCORING_WEIGHTS);
    expect(grades).toEqual([]);
    expect(bids).toEqual([]);
  });
});

describe("gradeWaiverLeagues", () => {
  function threeLeagueDashboard() {
    const { dashboard, league } = gradedLeague();
    const clone = (id: string, name: string) => {
      const copy = structuredClone(league);
      copy.id = id;
      copy.name = name;
      return copy;
    };
    const broken = clone("lg-broken", "Broken League");
    for (const row of broken.powerRankingsWeek) delete (row as { positionValues?: unknown }).positionValues;
    for (const row of broken.powerRankingsSeasonLong) delete (row as { positionValues?: unknown }).positionValues;
    dashboard.leagues = [clone("lg-a", "League A"), broken, clone("lg-c", "League C")];
    return dashboard;
  }

  it("grades the leagues after a league whose grading throws, and logs that league", () => {
    const dashboard = threeLeagueDashboard();
    const logs: string[] = [];
    const byLeague = gradeWaiverLeagues(dashboard, BUILTIN_SCORING_WEIGHTS, undefined, (m) => logs.push(m));
    expect(byLeague.get("lg-a")!.grades.length).toBeGreaterThan(0);
    expect(byLeague.get("lg-broken")).toEqual({ bids: [], grades: [] });
    expect(byLeague.get("lg-c")!.grades.length).toBeGreaterThan(0);
    expect(logs.some((line) => line.includes("lg-broken") && line.includes("grading failed"))).toBe(true);
  });

  it("logs a reason when a league produces no grades instead of a silent zero", () => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues.find((row) => row.id === "lg1")!;
    dashboard.rankings = dashboard.rankings.filter((row) => row.playerId === "p1");
    const logs: string[] = [];
    const byLeague = gradeWaiverLeagues(
      { ...dashboard, leagues: [{ ...league, tradeWaiverPool: [] }] },
      BUILTIN_SCORING_WEIGHTS,
      undefined,
      (m) => logs.push(m),
    );
    expect(byLeague.get("lg1")).toEqual({ bids: [], grades: [] });
    expect(logs.some((line) => line.includes("lg1") && line.includes("empty waiver pool"))).toBe(true);
  });

  it("reports emptyReason from waiverCacheFor: empty pool, and null when grades exist", () => {
    const emptyDash = baseDashboard();
    const emptyLeague = emptyDash.leagues.find((row) => row.id === "lg1")!;
    emptyDash.rankings = emptyDash.rankings.filter((row) => row.playerId === "p1");
    expect(waiverCacheFor(emptyDash, { ...emptyLeague, tradeWaiverPool: [] }, BUILTIN_SCORING_WEIGHTS).emptyReason).toBe("empty-pool");
    const { dashboard, league } = gradedLeague();
    expect(waiverCacheFor(dashboard, league, BUILTIN_SCORING_WEIGHTS).emptyReason).toBeNull();
  });
});

describe("scoreWaiverSuggestions pool cap", () => {
  it("caps a dynasty read by dynasty value and a week read by projection", () => {
    const dashboard = baseDashboard();
    const league = dashboard.leagues.find((row) => row.id === "lg1")!;
    const faRow = league.tradeWaiverPool[0]!;
    const crowd = Array.from({ length: 15 }, (_, i) => ({
      ...faRow, playerId: `crowd${i}`, name: `Crowd ${i}`, projection: 20,
    }));
    const stash = { ...faRow, playerId: "p-stash", name: "Stash", projection: 1 };
    league.tradeWaiverPool = [...crowd, stash];
    const row = (playerId: string, value: number) => ({
      formatKey: "dynasty-1qb-12t-1ppr", playerId, name: playerId, team: "BUF",
      position: "WR" as const, overallRank: 50, positionRank: 20, value, trend30Day: 0, isRookie: false,
    });
    dashboard.seasonLongRankings.push(
      row("p-stash", 9_000),
      ...crowd.map((player) => row(player.playerId, 100)),
    );
    const dynasty = scoreWaiverSuggestions(dashboard, league, BUILTIN_SCORING_WEIGHTS, { limit: 20, scoringWindow: "dynasty", poolSize: 15 });
    expect(dynasty.suggestions.map((suggestion) => suggestion.playerId)).toContain("p-stash");
    const week = scoreWaiverSuggestions(dashboard, league, BUILTIN_SCORING_WEIGHTS, { limit: 20, scoringWindow: "week", poolSize: 15 });
    expect(week.suggestions.map((suggestion) => suggestion.playerId)).not.toContain("p-stash");
  });
});

describe("leagueSchema compatibility", () => {
  it("still validates a cached league payload without waiverGrades", () => {
    const league = baseDashboard().leagues.find((row) => row.id === "lg1")!;
    const { waiverGrades: _unused, ...oldPayload } = league as typeof league & { waiverGrades?: unknown };
    expect(() => leagueSchema.parse(oldPayload)).not.toThrow();
  });
});
