import { afterEach, describe, expect, it, vi } from "vitest";
import {
  calendarNflSeason,
  fetchJsonWithRetry,
  isRetryableSourceFetchError,
  rosterForSleeperUser,
  sleeperWeeklyStatsMaxAgeMs,
} from "./sleeper.js";

const noSleep = async () => undefined;

function stubFetchSequence(steps: Array<{ status: number; body?: unknown } | { error: Error }>) {
  const fetchMock = vi.fn(async () => {
    const step = steps.shift();
    if (!step) throw new Error("unexpected extra fetch");
    if ("error" in step) throw step.error;
    return {
      ok: step.status >= 200 && step.status < 300,
      status: step.status,
      json: async () => step.body ?? {},
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("isRetryableSourceFetchError", () => {
  it("retries rate limits and server errors", () => {
    expect(isRetryableSourceFetchError(new Error("Source returned 429"))).toBe(true);
    expect(isRetryableSourceFetchError(new Error("Source returned 500"))).toBe(true);
    expect(isRetryableSourceFetchError(new Error("Source returned 503"))).toBe(true);
  });

  it("does not retry other 4xx responses", () => {
    expect(isRetryableSourceFetchError(new Error("Source returned 400"))).toBe(false);
    expect(isRetryableSourceFetchError(new Error("Source returned 404"))).toBe(false);
  });

  it("retries failures without an HTTP status (network, timeout)", () => {
    expect(isRetryableSourceFetchError(new Error("Source request timed out"))).toBe(true);
    expect(isRetryableSourceFetchError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableSourceFetchError("not an error")).toBe(true);
  });
});

describe("fetchJsonWithRetry", () => {
  it("returns the first successful response without retrying", async () => {
    const fetchMock = stubFetchSequence([{ status: 200, body: { ok: true } }]);
    await expect(fetchJsonWithRetry("https://example.test/x", { sleepFn: noSleep })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries a 503 and then succeeds", async () => {
    const fetchMock = stubFetchSequence([{ status: 503 }, { status: 200, body: [1, 2] }]);
    await expect(fetchJsonWithRetry("https://example.test/x", { sleepFn: noSleep })).resolves.toEqual([1, 2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a 429 and a network error before succeeding", async () => {
    const fetchMock = stubFetchSequence([
      { status: 429 },
      { error: new TypeError("fetch failed") },
      { status: 200, body: "done" },
    ]);
    await expect(fetchJsonWithRetry("https://example.test/x", { sleepFn: noSleep })).resolves.toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not retry a 404", async () => {
    const fetchMock = stubFetchSequence([{ status: 404 }]);
    await expect(fetchJsonWithRetry("https://example.test/x", { sleepFn: noSleep })).rejects.toThrow("Source returned 404");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("gives up after the bounded attempts and throws the last error", async () => {
    const fetchMock = stubFetchSequence([{ status: 500 }, { status: 500 }, { status: 500 }]);
    await expect(fetchJsonWithRetry("https://example.test/x", { sleepFn: noSleep })).rejects.toThrow("Source returned 500");
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not start another attempt once the caller's deadline has passed", async () => {
    const fetchMock = stubFetchSequence([{ status: 503 }, { status: 200, body: "late" }]);
    await expect(fetchJsonWithRetry("https://example.test/x", {
      sleepFn: noSleep,
      deadlineAtMs: Date.now() - 1,
    })).rejects.toThrow("Source returned 503");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("retries normally while the caller's deadline is still ahead", async () => {
    const fetchMock = stubFetchSequence([{ status: 503 }, { status: 200, body: "on time" }]);
    await expect(fetchJsonWithRetry("https://example.test/x", {
      sleepFn: noSleep,
      deadlineAtMs: Date.now() + 60_000,
    })).resolves.toBe("on time");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("rechecks the deadline after the backoff, before starting the next attempt", async () => {
    const fetchMock = stubFetchSequence([{ status: 503 }, { status: 200, body: "late" }]);
    await expect(fetchJsonWithRetry("https://example.test/x", {
      sleepFn: () => new Promise<void>((resolve) => setTimeout(resolve, 120)),
      deadlineAtMs: Date.now() + 30,
    })).rejects.toThrow("Source returned 503");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("rosterForSleeperUser", () => {
  const rosters = [
    { roster_id: 1, owner_id: "owner-1", co_owners: ["co-1"] },
    { roster_id: 2, owner_id: "owner-2", co_owners: null },
    { roster_id: 3, owner_id: "co-1" },
  ];

  it("finds the roster a user owns", () => {
    expect(rosterForSleeperUser(rosters, "owner-2")?.roster_id).toBe(2);
  });

  it("finds a co-owned roster", () => {
    expect(rosterForSleeperUser(rosters.slice(0, 2), "co-1")?.roster_id).toBe(1);
  });

  it("prefers the roster the user owns outright over one they co-own", () => {
    expect(rosterForSleeperUser(rosters, "co-1")?.roster_id).toBe(3);
  });

  it("returns nothing for a user with no team", () => {
    expect(rosterForSleeperUser(rosters, "stranger")).toBeUndefined();
  });
});

describe("weekly stats cache window", () => {
  const HALF_HOUR = 30 * 60 * 1000;

  it("keeps the short window for whichever season is current, not a fixed year", () => {
    expect(sleeperWeeklyStatsMaxAgeMs(2026, 2026)).toBe(HALF_HOUR);
    expect(sleeperWeeklyStatsMaxAgeMs(2027, 2027)).toBe(HALF_HOUR);
    expect(sleeperWeeklyStatsMaxAgeMs(2026, 2027)).toBeGreaterThan(HALF_HOUR);
  });

  it("reads January and February as the season that started the year before", () => {
    expect(calendarNflSeason(new Date("2026-12-21T00:00:00Z"))).toBe(2026);
    expect(calendarNflSeason(new Date("2027-01-15T00:00:00Z"))).toBe(2026);
    expect(calendarNflSeason(new Date("2027-09-10T00:00:00Z"))).toBe(2027);
  });
});
