import { describe, expect, it } from "vitest";
import { medianLabel, missingWeeksLabel, pickupSource, roundLabel, seedClassLabel, signedPoints, verdictCounts, verdictHeadline, weeksLabel } from "./season-review-view";

describe("season review labels", () => {
  it("names the verdict and counts the losses behind it", () => {
    expect(verdictHeadline("unlucky")).toBe("Mostly unlucky");
    expect(verdictHeadline("manager")).toBe("Mostly lineup and waiver calls");
    expect(verdictCounts({ losses: 6, fixable: 1 })).toBe("1 of 6 losses fixable");
    expect(verdictCounts({ losses: 1, fixable: 1 })).toBe("1 of 1 loss fixable");
    expect(verdictCounts({ losses: 0, fixable: 0 })).toBe("No losses");
  });
  it("signs points with a real minus and never prints negative zero", () => {
    expect(signedPoints(11.24)).toBe("+11.2");
    expect(signedPoints(-45.5)).toBe("−45.5");
    expect(signedPoints(-0.04)).toBe("0.0");
  });
  it("names rounds from the final back, and a two-week round by both weeks", () => {
    expect(roundLabel(3, 3)).toBe("Final");
    expect(roundLabel(2, 3)).toBe("Semifinal");
    expect(roundLabel(1, 3)).toBe("Quarterfinal");
    expect(roundLabel(1, 4)).toBe("Round 1");
    expect(weeksLabel([15])).toBe("Wk 15");
    expect(weeksLabel([16, 17])).toBe("Wk 16–17");
  });
  it("says how a pickup was there to be had", () => {
    expect(pickupSource({ kind: "free-agent", bid: null, budgetLeft: null })).toBe("Free agent");
    expect(pickupSource({ kind: "claim", bid: 5, budgetLeft: 60 })).toBe("Won for $5 · you had $60");
  });
  it("labels a median league's second game", () => {
    expect(medianLabel("W", null)).toBe("Median W");
    expect(medianLabel("L", "fixable")).toBe("Median L · Fixable");
  });
  it("words the seed class and the missing weeks", () => {
    expect(seedClassLabel("bye")).toBe("Bye");
    expect(seedClassLabel("out")).toBe("Missed playoffs");
    expect(missingWeeksLabel([3])).toBe("Week 3");
    expect(missingWeeksLabel([3, 9, 12])).toBe("Weeks 3, 9 and 12");
  });
});
