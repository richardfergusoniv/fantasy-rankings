import { describe, expect, it, vi } from "vitest";

vi.mock("./db.js", () => ({ db: {}, schema: {} }));

const { mergeChartExtrasPull } = await import("./nflverse-chart-extras");

const snapRows = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ week: 1, player: `Player ${index}`, team: "KC", position: "WR", offensePct: 0.5 }));
const teamRows = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, index) => [`T${index}`, { proe: 1 }]));

describe("mergeChartExtrasPull", () => {
  const previous = { snaps: snapRows(300), players: { "00-1": { rzTargetShare: 20 } }, teams: teamRows(32) };

  it("stores a full pull as it came", () => {
    const pbp = { players: { "00-2": { rzCarryShare: 30 } }, teams: teamRows(32) };
    const snaps = snapRows(400);
    expect(mergeChartExtrasPull(previous, snaps, pbp)).toEqual({ snaps, ...pbp });
  });

  it("keeps the previous snapshot when both sources are thin", () => {
    expect(mergeChartExtrasPull(previous, snapRows(5), { players: {}, teams: {} })).toBeNull();
  });

  it("carries the previous red-zone and PROE data over an empty pbp pull", () => {
    const snaps = snapRows(400);
    expect(mergeChartExtrasPull(previous, snaps, { players: {}, teams: {} })).toEqual({
      snaps,
      players: previous.players,
      teams: previous.teams,
    });
  });

  it("carries the previous snap rows over a thin snap pull", () => {
    const pbp = { players: {}, teams: teamRows(32) };
    expect(mergeChartExtrasPull(previous, snapRows(5), pbp)?.snaps).toBe(previous.snaps);
  });

  it("stores the thin half when there is nothing better to keep", () => {
    const snaps = snapRows(400);
    const pbp = { players: {}, teams: teamRows(4) };
    expect(mergeChartExtrasPull(null, snaps, pbp)).toEqual({ snaps, ...pbp });
  });
});
