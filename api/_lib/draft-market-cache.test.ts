import { describe, expect, it } from "vitest";
import { isDegradedDraftMarket } from "../draft-center.js";
import {
  DRAFT_MARKET_CACHE_KEY,
  draftMarketCacheKey,
  ffcFormatForLeague,
  type SleeperLeague,
} from "./sleeper.js";

function league(overrides: Partial<SleeperLeague> & Pick<SleeperLeague, "league_id" | "name">): SleeperLeague {
  return {
    total_rosters: 12,
    scoring_settings: { rec: 1 },
    roster_positions: ["QB", "RB", "WR", "TE"],
    settings: { type: 0 },
    ...overrides,
  };
}

describe("draftMarketCacheKey", () => {
  it("includes season and sorted unique season-long format keys", () => {
    const leagues = [
      league({ league_id: "1", name: "PPR 12", total_rosters: 12, scoring_settings: { rec: 1 } }),
      league({ league_id: "2", name: "Half 10", total_rosters: 10, scoring_settings: { rec: 0.5 } }),
      league({ league_id: "3", name: "PPR 12 dup", total_rosters: 12, scoring_settings: { rec: 1 } }),
    ];
    expect(draftMarketCacheKey(2026, leagues)).toBe(
      `${DRAFT_MARKET_CACHE_KEY}:2026:redraft-1qb-10t-0.5ppr,redraft-1qb-12t-1ppr`,
    );
  });

  it("differs across seasons and format sets so callers do not share ADP", () => {
    const ppr = [league({ league_id: "1", name: "PPR", total_rosters: 12, scoring_settings: { rec: 1 } })];
    const half = [league({ league_id: "2", name: "Half", total_rosters: 12, scoring_settings: { rec: 0.5 } })];
    expect(draftMarketCacheKey(2026, ppr)).not.toBe(draftMarketCacheKey(2026, half));
    expect(draftMarketCacheKey(2026, ppr)).not.toBe(draftMarketCacheKey(2025, ppr));
  });

  it("adds a rookie pool entry for dynasty leagues", () => {
    const dynasty = [
      league({
        league_id: "d1",
        name: "Dynasty SF",
        total_rosters: 12,
        scoring_settings: { rec: 1 },
        roster_positions: ["QB", "QB", "RB", "WR", "TE", "SUPER_FLEX"],
        settings: { type: 2 },
      }),
    ];
    expect(ffcFormatForLeague(dynasty[0]!)).toBe("2qb");
    expect(draftMarketCacheKey(2026, dynasty)).toBe(
      `${DRAFT_MARKET_CACHE_KEY}:2026:dynasty-2qb-12t-1ppr,rookie:dynasty-2qb-12t-1ppr`,
    );
  });

  it("separates leagues that share an FFC format but not a season-long format", () => {
    const superflex = ["QB", "RB", "WR", "TE", "SUPER_FLEX"];
    const ppr = [league({ league_id: "1", name: "SF PPR", roster_positions: superflex, scoring_settings: { rec: 1 } })];
    const half = [league({ league_id: "2", name: "SF Half", roster_positions: superflex, scoring_settings: { rec: 0.5 } })];
    expect(ffcFormatForLeague(ppr[0]!)).toBe(ffcFormatForLeague(half[0]!));
    expect(draftMarketCacheKey(2026, ppr)).not.toBe(draftMarketCacheKey(2026, half));
  });

  it("uses a stable empty-league suffix", () => {
    expect(draftMarketCacheKey(2026, [])).toBe(`${DRAFT_MARKET_CACHE_KEY}:2026:none`);
  });
});

describe("isDegradedDraftMarket", () => {
  const status = (ffc: boolean) => ({
    sourceStatus: { ffc, mfl: true, sleeperTrending: true, sleeperTrendingDrops: true, polymarket: false, kalshi: false, actionNetwork: false },
  });

  it("accepts a snapshot with FFC ADP and a players map", () => {
    expect(isDegradedDraftMarket(status(true), 2, 9000)).toBe(false);
  });

  it("rejects a snapshot whose FFC ADP failed for a caller with leagues", () => {
    expect(isDegradedDraftMarket(status(false), 2, 9000)).toBe(true);
  });

  it("rejects a snapshot built without the Sleeper players map", () => {
    expect(isDegradedDraftMarket(status(true), 2, 0)).toBe(true);
  });

  it("does not call a no-league snapshot degraded for lacking FFC ADP", () => {
    expect(isDegradedDraftMarket(status(false), 0, 9000)).toBe(false);
  });
});
