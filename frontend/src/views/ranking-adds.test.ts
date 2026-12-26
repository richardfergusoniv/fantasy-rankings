import { describe, expect, it } from "vitest";
import { rankingAddsState } from "./ranking-adds";

describe("rankingAddsState", () => {
  it("keeps a positive count as a count", () => {
    expect(rankingAddsState(1240)).toEqual({ kind: "positive", adds: 1240 });
  });

  it("reads only an explicit zero as no adds", () => {
    expect(rankingAddsState(0)).toEqual({
      kind: "zero",
      label: "No adds",
      title: "No Sleeper adds in the last 24 hours",
    });
  });

  it("reads a missing count as unavailable, not zero", () => {
    for (const adds of [null, undefined, Number.NaN]) {
      const state = rankingAddsState(adds);
      expect(state.kind).toBe("unknown");
      if (state.kind === "unknown") {
        expect(state.label).toBe("Adds n/a");
        expect(state.title).toContain("unavailable");
      }
    }
  });
});
