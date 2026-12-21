import { beforeEach, describe, expect, it, vi } from "vitest";

const selectResults: unknown[][] = [];
const fetchJsonMock = vi.fn();
const fetchHistoryMock = vi.fn();
const upsertMock = vi.fn(async (rows: unknown[]) => rows.length);

vi.mock("./auth.js", () => ({ resolveSleeperUserId: async () => "sleeper-1" }));
vi.mock("./viewer-league-access.js", () => ({ viewerUsesValueHistoryFormat: async () => true }));
vi.mock("./db.js", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          orderBy: vi.fn(async () => selectResults.shift() ?? []),
        })),
      })),
    })),
  },
  schema: {
    playerValueSnapshots: {
      playerId: "player_id",
      snapshotDate: "snapshot_date",
      formatKey: "format_key",
      playerName: "player_name",
      position: "position",
      value: "value",
    },
  },
}));
vi.mock("./sleeper.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./sleeper.js")>()),
  fetchJson: (...args: unknown[]) => fetchJsonMock(...args),
}));
vi.mock("./player-value-history.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./player-value-history.js")>()),
  fetchValidatedFantasyCalcHistory: (...args: unknown[]) => fetchHistoryMock(...args),
  upsertPlayerValueSnapshots: (rows: unknown[]) => upsertMock(rows),
}));

import { handleValueHistory } from "./value-history.js";

const FORMAT = "dynasty-1qb-12t-1ppr";

function utcDay(offsetDays: number): Date {
  const date = new Date();
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCDate(date.getUTCDate() + offsetDays);
  return date;
}
const dayKey = (offsetDays: number) => utcDay(offsetDays).toISOString().slice(0, 10);
const fantasyCalcDate = (offsetDays: number) => {
  const date = utcDay(offsetDays);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
};
const recentHistory = () => ({
  historicalValues: [-2, -1, 0].map((offset) => ({ date: fantasyCalcDate(offset), value: 999 })),
});
const currentRows = [1, 2, 3].map((id) => ({
  value: 5000,
  player: { id: 100 + id, sleeperId: `p${id}`, name: `Player ${id}`, position: "WR" },
}));

function request(playerIds: string): Request {
  return new Request(`https://example.com/api/value-history?formatKey=${FORMAT}&playerIds=${playerIds}`);
}

beforeEach(() => {
  selectResults.length = 0;
  fetchJsonMock.mockReset().mockResolvedValue(currentRows);
  fetchHistoryMock.mockReset();
  upsertMock.mockClear();
});

describe("handleValueHistory on-demand backfill", () => {
  it("refetches only stale players, one at a time, and never rewrites a stored day", async () => {
    // p1 is fresh; p2 and p3 last have a row two days ago.
    selectResults.push([
      { playerId: "p1", snapshotDate: dayKey(-1) },
      { playerId: "p2", snapshotDate: dayKey(-2) },
      { playerId: "p3", snapshotDate: dayKey(-2) },
    ]);
    let inFlight = 0;
    let maxInFlight = 0;
    fetchHistoryMock.mockImplementation(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return recentHistory();
    });

    const res = await handleValueHistory(request("p1,p2,p3"));
    expect(res.status).toBe(200);
    expect(fetchHistoryMock.mock.calls.map(([url]) => String(url).match(/\/(\d+)\?/)?.[1])).toEqual(["102", "103"]);
    expect(maxInFlight).toBe(1);
    // Saved player by player, so a cut-off request keeps what it finished.
    const written = upsertMock.mock.calls.flatMap(([rows]) => rows) as Array<{ playerId: string; snapshotDate: string }>;
    expect(written.map((row) => `${row.playerId}|${row.snapshotDate}`).sort()).toEqual([
      `p2|${dayKey(-1)}`, `p2|${dayKey(0)}`, `p3|${dayKey(-1)}`, `p3|${dayKey(0)}`,
    ]);
  });

  it("does not cache a response whose backfill failed", async () => {
    fetchHistoryMock.mockRejectedValue(new Error("Source returned 500"));
    const first = await handleValueHistory(request("p2"));
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("private, no-store");

    fetchHistoryMock.mockResolvedValue(recentHistory());
    await handleValueHistory(request("p2"));
    expect(fetchHistoryMock).toHaveBeenCalledTimes(2);
    // The failed attempt saved nothing; the retry saves its player.
    expect(upsertMock).toHaveBeenCalledTimes(1);
  });
});
