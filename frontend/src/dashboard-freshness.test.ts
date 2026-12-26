import { describe, expect, it } from "vitest";
import {
  dashboardFreshness,
  dataAgeLabel,
  dataTimeLabel,
  loadFailureMessage,
  refreshAnnouncement,
  refreshFailureMessage,
  updatedAgoLabel,
  type FreshnessInput,
} from "./dashboard-freshness";

const NOW = new Date("2026-10-24T18:00:00Z").getTime();

function fixture(overrides: Partial<FreshnessInput> = {}): FreshnessInput {
  return {
    status: "ok",
    asOf: "2026-10-24T17:55:00Z",
    rankingsAsOf: null,
    fantasyCalcAsOf: null,
    sourceErrors: [],
    ...overrides,
  };
}

describe("updatedAgoLabel", () => {
  it("reports minutes, hours, and dates", () => {
    expect(updatedAgoLabel("2026-10-24T17:59:40Z", NOW)).toBe("Updated just now");
    expect(updatedAgoLabel("2026-10-24T17:55:00Z", NOW)).toBe("Updated 5m ago");
    expect(updatedAgoLabel("2026-10-24T15:00:00Z", NOW)).toBe("Updated 3h ago");
    expect(updatedAgoLabel("2026-10-20T17:00:00Z", NOW)).toBe("Updated Oct 20");
    expect(updatedAgoLabel("not-a-date", NOW)).toBeNull();
    // A prior-year snapshot shows its year so old data is recognizable.
    expect(updatedAgoLabel("2025-10-24T17:00:00Z", NOW)).toBe("Updated Oct 24, 2025");
  });
});

describe("dashboardFreshness", () => {
  it("distinguishes our build time from underlying source times", () => {
    const info = dashboardFreshness(fixture({
      rankingsAsOf: "2026-10-24T12:00:00Z",
      fantasyCalcAsOf: "2026-10-23T09:00:00Z",
    }), NOW);
    expect(info.updatedLabel).toBe("Updated 5m ago");
    expect(info.sourceLabels).toEqual(["Rankings Oct 24", "Values Oct 23"]);
    expect(info.partial).toBe(false);
    expect(info.notes).toEqual([]);
  });

  it("surfaces simulated Sleeper, nflverse, and FantasyCalc failures while data stays usable", () => {
    // Mirrors the sourceErrors the build records when each source is down:
    // the dashboard still serves cached data, but the notes name what is out.
    const info = dashboardFreshness(fixture({
      status: "partial",
      sourceErrors: [
        "Sleeper projections are unavailable; kicker and DST rankings cannot update, and in-progress players may show their pregame projection.",
        "nflverse advanced stats are temporarily unavailable.",
        "FantasyCalc season-long rankings are unavailable for one or more league formats.",
      ],
    }), NOW);
    expect(info.partial).toBe(true);
    expect(info.notes).toHaveLength(3);
    expect(info.notes.join(" ")).toMatch(/Sleeper/);
    expect(info.notes.join(" ")).toMatch(/nflverse/);
    expect(info.notes.join(" ")).toMatch(/FantasyCalc/);
    // Cached data retained: build time still reported, not an error screen.
    expect(info.updatedLabel).toBe("Updated 5m ago");
  });

  it("treats non-empty sourceErrors as partial even when status is ok", () => {
    const info = dashboardFreshness(fixture({
      status: "ok",
      sourceErrors: ["NFL game status is unavailable; player rows are showing projections."],
    }), NOW);
    expect(info.partial).toBe(true);
    expect(info.notes).toHaveLength(1);
  });
});

describe("data age and refresh messages", () => {
  // Local-time dates, so the expected clock text does not depend on the machine's zone.
  const afternoon = new Date(2026, 9, 24, 15, 42).getTime();
  const iso = (ms: number) => new Date(ms).toISOString();

  it("ticks the age over from a later clock reading alone", () => {
    const asOf = iso(afternoon);
    expect(dataAgeLabel(asOf, afternoon + 20_000)).toBe("just now");
    expect(dataAgeLabel(asOf, afternoon + 3 * 60_000)).toBe("3m ago");
    expect(dataAgeLabel(asOf, afternoon + 4 * 60_000)).toBe("4m ago");
    expect(dataAgeLabel(asOf, afternoon + 2 * 3_600_000)).toBe("2h ago");
    expect(dataAgeLabel("not a date", afternoon)).toBeNull();
  });

  it("shows a clock time for today's data and adds the date for older data", () => {
    expect(dataTimeLabel(iso(afternoon), afternoon + 60_000)).toMatch(/^(3|15)[:.]42/);
    const nextDay = dataTimeLabel(iso(afternoon), afternoon + 26 * 3_600_000);
    expect(nextDay).toMatch(/24/);
    expect(nextDay).toMatch(/(3|15)[:.]42/);
    expect(dataTimeLabel("nope", afternoon)).toBeNull();
  });

  it("says a refresh failed and how old the data on screen is", () => {
    const message = refreshFailureMessage({ online: true, asOf: iso(afternoon), nowMs: afternoon + 5 * 60_000 });
    expect(message).toMatch(/^Couldn’t refresh\. Showing data from (3|15)[:.]42.*\.$/);
  });

  it("uses offline wording when the browser reports no connection", () => {
    const message = refreshFailureMessage({ online: false, asOf: iso(afternoon), nowMs: afternoon + 5 * 60_000 });
    expect(message).toMatch(/^You’re offline\. Showing data from /);
    expect(refreshFailureMessage({ online: false, asOf: null, nowMs: afternoon })).toBe("You’re offline. Reconnect, then try again.");
    expect(refreshFailureMessage({ online: true, asOf: null, nowMs: afternoon })).toBe("Couldn’t refresh. Try again in a minute.");
  });

  it("words the no-data screen's repeat failure", () => {
    expect(loadFailureMessage(true)).toBe("Still couldn’t load your data. Try again in a minute.");
    expect(loadFailureMessage(false)).toBe("You’re offline. Reconnect, then try again.");
  });

  it("announces a refresh starting, finishing and failing", () => {
    const base = { asOf: iso(afternoon), nowMs: afternoon + 60_000 };
    expect(refreshAnnouncement({ ...base, refreshing: false, outcome: null })).toBe("");
    expect(refreshAnnouncement({ ...base, refreshing: true, outcome: { status: "failed", online: true } })).toBe("Refreshing…");
    expect(refreshAnnouncement({ ...base, refreshing: false, outcome: { status: "updated", atMs: afternoon + 30_000 } })).toMatch(/^Updated (3|15)[:.]42/);
    expect(refreshAnnouncement({ ...base, refreshing: false, outcome: { status: "failed", online: true } })).toMatch(/^Couldn’t refresh\./);
  });
});
