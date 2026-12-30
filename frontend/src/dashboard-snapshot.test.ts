import { describe, expect, it, vi } from "vitest";
import { DashboardSnapshotConflict } from "./api";
import { assertBootstrapSnapshot, assertSnapshotSection, retrySnapshotConflict } from "./dashboard-snapshot";

describe("dashboard snapshot boundaries", () => {
  const team = { section: "team" as const, data: { leagues: [] }, snapshotVersion: "A" };
  const trade = { section: "trade" as const, data: { leagues: [] }, snapshotVersion: "B" };

  it("allows an empty build poll and rejects mixed and unversioned payloads", () => {
    const pending = { snapshotVersion: null, sections: { team: { section: "team", data: null } } } as const;
    expect(assertBootstrapSnapshot(pending)).toBe(pending);
    expect(() => assertBootstrapSnapshot({ snapshotVersion: null, sections: { team } })).toThrow(DashboardSnapshotConflict);
    expect(() => assertBootstrapSnapshot({ snapshotVersion: "A", sections: { team, trade } })).toThrow(DashboardSnapshotConflict);
    expect(() => assertSnapshotSection(trade, "A")).toThrow(DashboardSnapshotConflict);
    expect(() => assertSnapshotSection(trade, "B")).not.toThrow();
  });

  it("retries a conflict once and propagates repeat conflicts", async () => {
    const load = vi.fn().mockRejectedValue(new DashboardSnapshotConflict());
    await expect(retrySnapshotConflict(load, load)).rejects.toThrow(DashboardSnapshotConflict);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("returns a coherent retry and leaves transport errors to the query policy", async () => {
    const recover = vi.fn().mockResolvedValue("B");
    await expect(retrySnapshotConflict(async () => { throw new DashboardSnapshotConflict(); }, recover)).resolves.toBe("B");
    await expect(retrySnapshotConflict(async () => { throw new Error("offline"); }, recover)).rejects.toThrow("offline");
    expect(recover).toHaveBeenCalledTimes(1);
  });
});
