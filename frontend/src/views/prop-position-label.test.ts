import { describe, expect, it } from "vitest";
import {
  matchesPropPositionFilter,
  propPositionFilterCode,
  propPositionLabel,
} from "./prop-position-label";

describe("propPositionFilterCode", () => {
  it("passes through the six filterable positions", () => {
    for (const code of ["QB", "RB", "WR", "TE", "K", "DEF"]) {
      expect(propPositionFilterCode(code)).toBe(code);
    }
  });

  it("returns null for unmapped positions instead of coercing them", () => {
    expect(propPositionFilterCode("LB")).toBeNull();
    expect(propPositionFilterCode("CB")).toBeNull();
    expect(propPositionFilterCode("DE")).toBeNull();
    expect(propPositionFilterCode("wr")).toBeNull();
    expect(propPositionFilterCode(null)).toBeNull();
    expect(propPositionFilterCode(undefined)).toBeNull();
    expect(propPositionFilterCode("")).toBeNull();
  });
});

describe("propPositionLabel", () => {
  it("labels filterable positions with their code", () => {
    expect(propPositionLabel("WR")).toBe("WR");
    expect(propPositionLabel("DEF")).toBe("DEF");
  });

  it("keeps the raw position for unmapped players", () => {
    expect(propPositionLabel("LB")).toBe("LB");
    expect(propPositionLabel(" cb ")).toBe("CB");
  });

  it("returns null when there is no position to show", () => {
    expect(propPositionLabel(null)).toBeNull();
    expect(propPositionLabel("")).toBeNull();
    expect(propPositionLabel("   ")).toBeNull();
  });
});

describe("matchesPropPositionFilter", () => {
  it("shows every line under All", () => {
    expect(matchesPropPositionFilter("WR", "ALL")).toBe(true);
    expect(matchesPropPositionFilter("LB", "ALL")).toBe(true);
  });

  it("never files an unmapped position under a filter", () => {
    expect(matchesPropPositionFilter("LB", "WR")).toBe(false);
    expect(matchesPropPositionFilter("LB", "DEF")).toBe(false);
  });

  it("matches filterable positions exactly", () => {
    expect(matchesPropPositionFilter("WR", "WR")).toBe(true);
    expect(matchesPropPositionFilter("WR", "RB")).toBe(false);
  });
});
