import { describe, expect, it } from "vitest";
import { buildPropHistory } from "../../../api/_lib/prop-line-reads";
import { defaultPropHistoryWeek, missingPropWeekLabel, propHistoryRefreshOptions, propHistoryWeekAt, propWeekReadout } from "./prop-history-state";

const played = new Set([6]);
const covered = new Set([6]);

describe("prop history availability", () => {
  it("grades a played week with no stat row as a zero against this week's line", () => {
    const history = buildPropHistory("receptions", 0.5, [], played, covered);
    expect(history.cells[0]).toMatchObject({ week: 6, line: 0.5, actual: 0, result: "under" });
  });

  it("labels a played week with unusable stats, and a week he did not play", () => {
    expect(missingPropWeekLabel(6, played)).toBe("stats unavailable");
    expect(missingPropWeekLabel(6, new Set())).toBe("no game");
  });

  it("does not call an unsupported market a missing line", () => {
    expect(buildPropHistory("longest_reception", 12.5, [], played, covered).cells).toEqual([]);
    expect(missingPropWeekLabel(6, played)).toBe("stats unavailable");
  });

  it("keeps a stable staleTime and does not poll for unused weeklyLines degradation", () => {
    const options = propHistoryRefreshOptions(6 * 60 * 60 * 1000);
    expect(options.staleTime).toBe(6 * 60 * 60 * 1000);
    expect(options.refetchInterval).toBe(false);
  });
});

describe("prop history readout", () => {
  const format = (value: number) => value.toFixed(1);

  it("says the result in words, not only by color", () => {
    expect(propWeekReadout(7, { actual: 68.5, line: 55.5, result: "over" }, played, format)).toBe("W7: 68.5, over the 55.5 line");
    expect(propWeekReadout(8, { actual: 40, line: 55.5, result: "under" }, played, format)).toBe("W8: 40.0, under the 55.5 line");
    expect(propWeekReadout(9, { actual: 55.5, line: 55.5, result: "push" }, played, format)).toBe("W9: 55.5, a push on the 55.5 line");
  });

  it("explains a week with no graded game", () => {
    expect(propWeekReadout(5, undefined, played, format)).toBe("W5: no game");
    expect(propWeekReadout(6, undefined, played, format)).toBe("W6: stats unavailable");
  });

  it("opens on the latest graded week", () => {
    expect(defaultPropHistoryWeek([1, 2, 3, 4], new Set([1, 3]))).toBe(3);
    expect(defaultPropHistoryWeek([1, 2], new Set())).toBe(2);
    expect(defaultPropHistoryWeek([], new Set([1]))).toBeNull();
  });

  it("maps a tap to the week under it and clamps past the ends", () => {
    const weeks = [1, 2, 3, 4];
    expect(propHistoryWeekAt(weeks, 0, 100)).toBe(1);
    expect(propHistoryWeekAt(weeks, 49, 100)).toBe(2);
    expect(propHistoryWeekAt(weeks, 99, 100)).toBe(4);
    expect(propHistoryWeekAt(weeks, 140, 100)).toBe(4);
    expect(propHistoryWeekAt(weeks, -5, 100)).toBe(1);
    expect(propHistoryWeekAt(weeks, 10, 0)).toBeNull();
    expect(propHistoryWeekAt([], 10, 100)).toBeNull();
  });
});
