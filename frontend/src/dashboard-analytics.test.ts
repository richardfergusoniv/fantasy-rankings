import { describe, expect, it } from "vitest";
import { withStreamedAnalytics, withStreamedTrade } from "./dashboard-analytics";
import type { Dashboard } from "./dashboard-types";

const emptyAnalytics: Dashboard["analytics"] = { asOf: null, throughWeek: null, sourceUrl: "", entities: [], teamUsage: [], teamRecords: [] };
const populatedAnalytics: Dashboard["analytics"] = {
  asOf: "2026-10-23T00:00:00.000Z",
  throughWeek: 7,
  sourceUrl: "https://example.com",
  entities: [{ id: "p1" } as Dashboard["analytics"]["entities"][number]],
  teamUsage: [],
  teamRecords: [],
};

function dashboardWith(analytics: Dashboard["analytics"], marker: string): Dashboard {
  return { asOf: "2026-10-23T00:00:00.000Z", analytics, marker } as unknown as Dashboard;
}

describe("withStreamedAnalytics", () => {
  it("fills an empty analytics section from the streamed dashboard for the same snapshot", () => {
    const winner = dashboardWith(emptyAnalytics, "winner");
    const streamed = dashboardWith(populatedAnalytics, "streamed");
    const merged = withStreamedAnalytics(winner, streamed);
    expect(merged?.analytics).toBe(populatedAnalytics);
    expect((merged as unknown as { marker: string }).marker).toBe("winner");
  });

  it("does not copy analytics from an older snapshot into a newer dashboard", () => {
    const winner = dashboardWith(emptyAnalytics, "winner");
    const streamed = { ...dashboardWith(populatedAnalytics, "streamed"), asOf: "2026-10-22T00:00:00.000Z" } as Dashboard;
    expect(withStreamedAnalytics(winner, streamed)).toBe(winner);
  });

  it("keeps the winner's analytics when it is already populated", () => {
    const winner = dashboardWith(populatedAnalytics, "winner");
    const streamed = dashboardWith(populatedAnalytics, "streamed");
    expect(withStreamedAnalytics(winner, streamed)).toBe(winner);
  });

  it("keeps the winner when the streamed analytics is also empty", () => {
    const winner = dashboardWith(emptyAnalytics, "winner");
    const streamed = dashboardWith(emptyAnalytics, "streamed");
    expect(withStreamedAnalytics(winner, streamed)).toBe(winner);
  });

  it("passes through missing candidates", () => {
    const streamed = dashboardWith(populatedAnalytics, "streamed");
    expect(withStreamedAnalytics(undefined, streamed)).toBeUndefined();
    const winner = dashboardWith(emptyAnalytics, "winner");
    expect(withStreamedAnalytics(winner, undefined)).toBe(winner);
  });
});

describe("withStreamedTrade", () => {
  type TradeLeague = Pick<Dashboard["leagues"][number], "id" | "tradeTeams" | "tradeStarterSlots">;
  const team = { rosterId: 1 } as Dashboard["leagues"][number]["tradeTeams"][number];
  const dashboardOf = (asOf: string, leagues: TradeLeague[]): Dashboard => ({ asOf, leagues } as unknown as Dashboard);
  const asOf = "2026-10-23T00:00:00.000Z";

  it("fills empty trade teams from the streamed dashboard of the same snapshot", () => {
    const cached = dashboardOf(asOf, [{ id: "a", tradeTeams: [], tradeStarterSlots: [] }, { id: "b", tradeTeams: [team], tradeStarterSlots: ["QB"] }]);
    const streamed = dashboardOf(asOf, [{ id: "a", tradeTeams: [team], tradeStarterSlots: ["RB"] }, { id: "b", tradeTeams: [], tradeStarterSlots: [] }]);
    const merged = withStreamedTrade(cached, streamed);
    expect(merged?.leagues[0]).toMatchObject({ tradeTeams: [team], tradeStarterSlots: ["RB"] });
    expect(merged?.leagues[1]).toBe(cached.leagues[1]);
  });

  it("returns the same dashboard when there is nothing to fill or the snapshots differ", () => {
    const cached = dashboardOf(asOf, [{ id: "a", tradeTeams: [], tradeStarterSlots: [] }]);
    expect(withStreamedTrade(cached, dashboardOf(asOf, [{ id: "a", tradeTeams: [], tradeStarterSlots: [] }]))).toBe(cached);
    expect(withStreamedTrade(cached, dashboardOf("2026-10-22T00:00:00.000Z", [{ id: "a", tradeTeams: [team], tradeStarterSlots: [] }]))).toBe(cached);
    expect(withStreamedTrade(cached, undefined)).toBe(cached);
  });
});
