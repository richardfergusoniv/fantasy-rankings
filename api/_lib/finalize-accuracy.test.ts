import { describe, expect, it } from "vitest";
import { PPFD_ACTUAL_PPR_SCORING, actualScoringFor, backfillWeekCompleted, finishedBeforeWeek, firstDownBoardPrecedesCapture, lastFinishedRegularWeek, scoreWeeklyActual, weeksToBackfill } from "./finalize-accuracy.js";

describe("scoreWeeklyActual", () => {
  it("scores PPFD league actuals in canonical PPR", () => {
    const points = scoreWeeklyActual(
      "WR",
      { rec: 5, rec_yd: 60, rec_td: 1 },
      "ppfd",
    );
    // 5*1 + 60*0.1 + 1*6 = 17
    expect(points).toBe(17);
    expect(PPFD_ACTUAL_PPR_SCORING.rec).toBe(1);
  });

  it("uses half-PPR when scoring is halfPpr", () => {
    const points = scoreWeeklyActual(
      "WR",
      { rec: 5, rec_yd: 60, rec_td: 1 },
      "halfPpr",
    );
    // 5*0.5 + 60*0.1 + 1*6 = 14.5
    expect(points).toBe(14.5);
  });

  it("accepts full league scoring_settings records", () => {
    const points = scoreWeeklyActual(
      "TE",
      { rec: 4, rec_yd: 40, rec_td: 1 },
      { ...PPFD_ACTUAL_PPR_SCORING, rec: 1, bonus_rec_te: 0.5 },
    );
    // 4*1 + 4*0.5 + 40*0.1 + 1*6 = 16
    expect(points).toBe(16);
  });

  it("scores two-point conversions in canonical PPR", () => {
    const points = scoreWeeklyActual(
      "RB",
      { rush_yd: 10, rush_2pt: 1 },
      "ppr",
    );
    // 10*0.1 + 1*2 = 3
    expect(points).toBe(3);
    expect(PPFD_ACTUAL_PPR_SCORING.pass_2pt).toBe(2);
    expect(PPFD_ACTUAL_PPR_SCORING.rec_2pt).toBe(2);
  });

  it("returns null for empty stats", () => {
    expect(scoreWeeklyActual("RB", {}, "ppr")).toBeNull();
  });
});

describe("lastFinishedRegularWeek", () => {
  it("is the week before the current one during the regular season", () => {
    expect(lastFinishedRegularWeek({ season: 2026, week: 16, seasonType: "regular" })).toEqual({ season: 2026, week: 15 });
    expect(lastFinishedRegularWeek({ season: 2026, week: 1, seasonType: "regular" })).toEqual({ season: 2025, week: 18 });
  });

  it("is this season's week 18 in the postseason, whatever week number Sleeper reports", () => {
    expect(lastFinishedRegularWeek({ season: 2026, week: 1, seasonType: "post" })).toEqual({ season: 2026, week: 18 });
    expect(lastFinishedRegularWeek({ season: 2026, week: 19, seasonType: "post" })).toEqual({ season: 2026, week: 18 });
    expect(finishedBeforeWeek({ season: 2026, week: 1, seasonType: "post" })).toBe(19);
    expect(finishedBeforeWeek({ season: 2026, week: 16, seasonType: "regular" })).toBe(16);
  });

  it("is last season's week 18 in the preseason", () => {
    expect(lastFinishedRegularWeek({ season: 2027, week: 3, seasonType: "pre" })).toEqual({ season: 2026, week: 18 });
  });
});

describe("actualScoringFor", () => {
  it("scores in the league's own settings, and not at all when they are unknown", () => {
    const settings = { rec: 1, bonus_rec_te: 0.5 };
    expect(actualScoringFor(false, settings)).toBe(settings);
    expect(actualScoringFor(false, undefined)).toBeNull();
    expect(actualScoringFor(true, undefined)).toBe("ppfd");
  });
});

describe("backfill cursor", () => {
  it("lists only the finished weeks after the cursor, in order, without repeats", () => {
    expect(weeksToBackfill([6, 4, 5, 5, 9, 7], 0)).toEqual([4, 5, 6, 7, 9]);
    expect(weeksToBackfill([4, 5, 6, 7, 9], 6)).toEqual([7, 9]);
    expect(weeksToBackfill([4, 5], 9)).toEqual([]);
  });
});

describe("backfillWeekCompleted", () => {
  it("is complete only with no errors and every row read", () => {
    expect(backfillWeekCompleted({ errors: 0, truncated: false })).toBe(true);
    expect(backfillWeekCompleted({ errors: 2, truncated: false })).toBe(false);
    expect(backfillWeekCompleted({ errors: 0, truncated: true })).toBe(false);
  });

  it("is not complete when copying finals onto scoring snapshots failed", () => {
    expect(backfillWeekCompleted({ errors: 0, truncated: false, snapshotsOk: false })).toBe(false);
    expect(backfillWeekCompleted({ errors: 0, truncated: false, snapshotsOk: true })).toBe(true);
    expect(backfillWeekCompleted({ errors: 0, truncated: false })).toBe(true);
  });
});

describe("firstDownBoardPrecedesCapture", () => {
  const captured = new Date("2026-10-18T16:00:00Z");
  it("uses a board built before the projection was captured", () => {
    expect(firstDownBoardPrecedesCapture("2026-10-17T20:00:00Z", captured)).toBe(true);
    expect(firstDownBoardPrecedesCapture("2026-10-18T16:00:00Z", captured)).toBe(true);
  });
  it("leaves the row empty for a board built after the capture, or an unreadable date", () => {
    expect(firstDownBoardPrecedesCapture("2026-10-18T16:00:01Z", captured)).toBe(false);
    expect(firstDownBoardPrecedesCapture("not a date", captured)).toBe(false);
  });
});
