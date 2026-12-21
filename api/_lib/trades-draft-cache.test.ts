import { describe, expect, it } from "vitest";
import {
  draftHasRosterMapping,
  HISTORICAL_DRAFT_PICK_MAP_CACHE_MS,
  isDraftPickMapCacheFresh,
  nflSeasonYearAt,
  pastSeasonRowNeedsFinalFetch,
} from "./trades.js";

describe("pastSeasonRowNeedsFinalFetch", () => {
  it("refetches a past season once when it was last saved as the newest league", () => {
    // Saved while the 2026 league was the root, now read through the renewed 2027 league.
    expect(pastSeasonRowNeedsFinalFetch("lg2026", "lg2026", "lg2027")).toBe(true);
  });

  it("keeps a past season saved after the league was renewed", () => {
    expect(pastSeasonRowNeedsFinalFetch("lg2027", "lg2026", "lg2027")).toBe(false);
    expect(pastSeasonRowNeedsFinalFetch("lg2027", "lg2026", "lg2028")).toBe(false);
  });

  it("leaves the newest league to its own daily refresh", () => {
    expect(pastSeasonRowNeedsFinalFetch("lg2027", "lg2027", "lg2027")).toBe(false);
  });
});

describe("nflSeasonYearAt", () => {
  it("treats January and February as the prior NFL season", () => {
    expect(nflSeasonYearAt(Date.UTC(2026, 0, 15))).toBe(2025);
    expect(nflSeasonYearAt(Date.UTC(2026, 1, 28))).toBe(2025);
  });

  it("uses the calendar year from March onward", () => {
    expect(nflSeasonYearAt(Date.UTC(2026, 2, 1))).toBe(2026);
    expect(nflSeasonYearAt(Date.UTC(2026, 9, 13))).toBe(2026);
  });
});

describe("isDraftPickMapCacheFresh", () => {
  const now = Date.UTC(2026, 9, 13, 12); // Oct 13 2026 → season 2026
  const ttl = HISTORICAL_DRAFT_PICK_MAP_CACHE_MS;

  it("never expires past-season-only maps", () => {
    const fetchedAt = new Date(now - ttl * 10);
    expect(isDraftPickMapCacheFresh(fetchedAt, [2024, 2025], now, ttl)).toBe(true);
  });

  it("expires a current-season map after the TTL", () => {
    const stale = new Date(now - ttl - 1);
    const fresh = new Date(now - ttl + 1_000);
    expect(isDraftPickMapCacheFresh(stale, [2025, 2026], now, ttl)).toBe(false);
    expect(isDraftPickMapCacheFresh(fresh, [2026], now, ttl)).toBe(true);
  });

  it("keeps a current-season map within the TTL", () => {
    const fetchedAt = new Date(now - 60_000);
    expect(isDraftPickMapCacheFresh(fetchedAt, [2026], now, ttl)).toBe(true);
  });
});

describe("draftHasRosterMapping", () => {
  it("is true when slot_to_roster_id or draft_order is present", () => {
    expect(draftHasRosterMapping({ slot_to_roster_id: { "1": 3 } })).toBe(true);
    expect(draftHasRosterMapping({ draft_order: { ownerA: 1 } })).toBe(true);
  });

  it("is false when neither mapping source exists", () => {
    expect(draftHasRosterMapping({})).toBe(false);
    expect(draftHasRosterMapping({ slot_to_roster_id: {}, draft_order: {} })).toBe(false);
  });
});
