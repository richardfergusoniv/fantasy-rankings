import { describe, expect, it } from "vitest";
import { scoreProjectedDefenseStats } from "./defense-scoring.js";

describe("scoreProjectedDefenseStats yards-allowed tiers", () => {
  it("scores 500+ yards in the 500-549 and 550+ tiers", () => {
    const settings = { yds_allow_450_499: -5, yds_allow_500_549: -6, yds_allow_550p: -7 };
    expect(scoreProjectedDefenseStats({ yds_allow: 480 }, settings)).toBe(-5);
    expect(scoreProjectedDefenseStats({ yds_allow: 520 }, settings)).toBe(-6);
    expect(scoreProjectedDefenseStats({ yds_allow: 600 }, settings)).toBe(-7);
  });

  it("uses a single 500+ key when that is what the league carries", () => {
    const settings = { yds_allow_450_499: -5, yds_allow_500p: -6 };
    expect(scoreProjectedDefenseStats({ yds_allow: 520 }, settings)).toBe(-6);
    expect(scoreProjectedDefenseStats({ yds_allow: 600 }, settings)).toBe(-6);
  });
});
