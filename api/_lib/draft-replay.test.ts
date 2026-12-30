import { describe, expect, it } from "vitest";
import { gradeDraft, rookieValueReplay, type GradedPick } from "./draft-grade.js";
import { matchupScores, replayPoints } from "./draft-replay-data.js";
import { weeklyLineup, type ReplayWeek } from "./draft-replay.js";

const pick = (pickNo: number, rosterId: number, playerId: string, position = "WR"): GradedPick =>
  ({ pickNo, rosterId, playerId, name: playerId, position });

function game(week: number, scores: Record<string, number>, forecast: Record<string, number | null> = {}): ReplayWeek {
  return {
    week, actual: 10, opponent: 10, inactive: new Set(), protectedIds: new Set(),
    players: new Map(Object.entries(scores).map(([id, points]) => [id, {
      playerId: id, name: id, position: "WR", projected: id in forecast ? forecast[id]! : 10, points,
    }])),
  };
}

describe("draft availability", () => {
  it("reserves later own picks and excludes keepers, earlier duplicate rows and picks beyond a round", () => {
    const picks = [
      pick(1, 2, "gone"), pick(2, 1, "first"), pick(3, 1, "later"),
      { ...pick(4, 2, "locked"), keeper: true }, pick(5, 2, "gone"), pick(6, 2, "near"), pick(7, 2, "far"),
    ];
    const values = new Map([["gone", 95], ["first", 1], ["later", 99], ["locked", 90], ["near", 5], ["far", 80]]);
    const result = rookieValueReplay({ picks, rosterId: 1, teams: 4, values });
    expect(result.hindsight.picks.map((row) => row.best?.playerId)).toEqual(["near", undefined]);
    expect(result.hindsight.valueGainPct).toBe(4);
  });
});

describe("season replay", () => {
  it("scores missing defensive and offensive matchup rows using the league's rules", () => {
    const league = { rankingField: "ppr" as const, scoringSettings: { sack: 2, rec: 0.5 } };
    expect(replayPoints(pick(1, 1, "SEA", "DEF"), { sack: 3 }, league)).toBe(6);
    expect(replayPoints(pick(2, 2, "wr"), { rec: 3 }, league)).toBe(1.5);
  });

  it("uses custom matchup scores and skips unplayed weeks and byes", () => {
    const mine = { roster_id: 1, matchup_id: 4, points: 0 };
    const other = { roster_id: 2, matchup_id: 4, points: 0 };
    expect(matchupScores([mine, other], 1)).toBeNull();
    expect(matchupScores([{ ...mine, points: 12 }], 1)).toBeNull();
    expect(matchupScores([mine, { ...other, custom_points: 7 }], 1)).toEqual({ actual: 0, opponent: 7 });
  });

  it("chooses a single roster by games won over cumulative points and compares every plan with fixed opponents", () => {
    const picks = [pick(1, 1, "drafted"), pick(2, 2, "steady"), pick(3, 3, "boom")];
    const replayWeeks = [
      game(1, { drafted: 9, steady: 11, boom: 5 }),
      game(2, { drafted: 8, steady: 12, boom: 5 }),
      game(3, { drafted: 11, steady: 5, boom: 70 }),
    ];
    const grade = gradeDraft({ picks, ownRosterId: 1, teams: 3, slots: ["WR"], draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks });
    expect(grade.picks[0]?.better.best?.playerId).toBe("steady");
    expect(grade.hindsight?.plans.filter((plan) => plan.name === "Balanced")).toHaveLength(4);
    const replay = grade.hindsight!.replay!;
    expect(replay.actual).toEqual({ wins: 0, losses: 0, ties: 3, points: 30 });
    expect(replay.drafted).toMatchObject({ wins: 1, points: 28 });
    expect(replay.revised).toMatchObject({ wins: 2, points: 28 });
    expect(replay.revised.flips).toEqual([1, 2, 3]);
    expect(replay.execution).toEqual(replay.revised);
  });

  it("offers close calls to both rosters, preserving missing projections and protected starters", () => {
    const picks = [pick(1, 1, "starter"), pick(2, 2, "upgrade"), pick(5, 1, "bench")];
    const replayWeeks = [game(1, { starter: 2, upgrade: 4, bench: 18 }, { bench: 9 }),
      game(2, { starter: 1, upgrade: 6, bench: 20 }, { starter: null, upgrade: null, bench: 16 }),
      game(3, { starter: 1, upgrade: 7, bench: 25 }, { bench: 11 })];
    replayWeeks[2]!.protectedIds = new Set(["starter", "upgrade"]);
    const replay = gradeDraft({ picks, ownRosterId: 1, teams: 2, slots: ["WR"], draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks }).hindsight!.replay!;
    expect(replay.drafted.points).toBe(20);
    expect(replay.revised.points).toBe(31);
  });

  it("uses reasonable outcomes for both strategy selection and pick execution, even when pregame ranking favors the other pick", () => {
    const picks = [pick(1, 1, "starter"), pick(2, 2, "pregame"), pick(3, 3, "close"), pick(6, 1, "bench")];
    const replayWeeks = [game(1, { starter: 4, pregame: 12, close: 3, bench: 20 },
      { starter: 15, pregame: 14, close: 11, bench: 10 })];
    const grade = gradeDraft({ picks, ownRosterId: 1, teams: 3, slots: ["WR"], draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks });
    const replay = grade.hindsight!.replay!;
    expect(replay.drafted.points).toBe(4);
    expect(replay.execution).toMatchObject({ wins: 1, points: 20, changes: 1, flips: [1] });
    expect(replay.revised).toEqual(replay.execution);
    expect(grade.picks[0]?.better.best?.playerId).toBe("close");
  });

  it("breaks equal wins by points and then keeps the fewest changes across plans", () => {
    const picks = [pick(1, 1, "starter"), pick(2, 2, "alternative", "RB"), pick(4, 1, "later")];
    const week = game(1, { starter: 11, alternative: 11, later: 12 });
    week.players.get("alternative")!.position = "RB";
    const grade = gradeDraft({ picks, ownRosterId: 1, teams: 3, slots: ["FLEX"], draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks: [week] });
    expect(grade.hindsight?.replay?.revised).toMatchObject({ wins: 1, points: 12, changes: 0 });
    expect(grade.hindsight?.plans[0]?.yours).toBe(true);
  });

  it("keeps a protected WR in the dedicated slot for either league slot order", () => {
    const picks = [pick(1, 1, "locked"), pick(3, 1, "second"), pick(5, 1, "back", "RB")];
    const week = game(1, { locked: 13, second: 4, back: 20 }, { locked: 11, second: 10, back: 9 });
    week.players.get("back")!.position = "RB";
    week.protectedIds.add("locked");
    week.opponent = 25;
    const results = [["WR", "FLEX"], ["FLEX", "WR"]].map((slots) => gradeDraft({
      picks, ownRosterId: 1, teams: 2, slots, draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks: [week],
    }).hindsight!.replay!);
    expect(results.map(({ drafted }) => drafted)).toMatchObject([
      { points: 33, wins: 1, losses: 0 }, { points: 33, wins: 1, losses: 0 },
    ]);
    expect(results[0]).toEqual(results[1]);
  });

  it("preserves distinct flex eligibility and uses a bench player only once", () => {
    const picks = [pick(1, 1, "a"), pick(3, 1, "b"), pick(5, 1, "back", "RB"), pick(7, 1, "qb", "QB")];
    const week = game(1, { a: 2, b: 4, back: 20, qb: 50 }, { back: 9, qb: 9 });
    week.players.get("back")!.position = "RB";
    week.players.get("qb")!.position = "QB";
    for (const slots of [["REC_FLEX", "WRRB_FLEX"], ["WRRB_FLEX", "REC_FLEX"], ["FLEX", "FLEX"]]) {
      const replay = gradeDraft({
        picks, ownRosterId: 1, teams: 2, slots, draftDayBoard: new Map(), todayBoard: new Map(), replayWeeks: [week],
      }).hindsight!.replay!;
      // The RB can replace only b in WRRB_FLEX, or either WR with two full FLEX slots.
      expect(replay.drafted.points).toBe(slots.includes("WRRB_FLEX") ? 22 : 24);
    }
  });

  it("moves a receiver to a dedicated slot to make room in flex, with each starter counted once", () => {
    const week = game(1, { a: 11, b: 7 });
    week.players.get("b")!.position = "RB";
    const roster = [pick(1, 1, "a"), pick(2, 1, "b", "RB")];
    expect(weeklyLineup(roster, ["FLEX", "WR"], week).pregame).toBe(18);
    week.inactive.add("b");
    expect(weeklyLineup(roster, ["FLEX", "WR"], week).pregame).toBe(11);
  });
});
