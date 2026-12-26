import { describe, expect, it } from "vitest";
import { formatClockWithZone, formatDayTimeWithZone, formatStampWithZone, formatWeekdayTimeWithZone } from "./format-time";

const KICKOFF = Date.parse("2026-10-25T20:00:00Z");

describe("formatDayTimeWithZone", () => {
  it("shows the same kickoff in the reader's zone with a short zone name", () => {
    expect(formatDayTimeWithZone(KICKOFF, "America/Los_Angeles")).toBe("Sun, Oct 25, 1:00 PM PDT");
    expect(formatDayTimeWithZone(KICKOFF, "America/New_York")).toBe("Sun, Oct 25, 4:00 PM EDT");
    expect(formatDayTimeWithZone(KICKOFF, "America/Chicago")).toBe("Sun, Oct 25, 3:00 PM CDT");
  });

  it("moves the day when the zone crosses midnight", () => {
    expect(formatDayTimeWithZone(Date.parse("2026-10-27T00:15:00Z"), "America/Los_Angeles")).toBe("Mon, Oct 26, 5:15 PM PDT");
    expect(formatDayTimeWithZone("2026-10-27T00:15:00Z", "UTC")).toBe("Tue, Oct 27, 12:15 AM UTC");
  });

  it("switches to the standard-time name after the clocks change", () => {
    expect(formatDayTimeWithZone(Date.parse("2026-11-15T21:25:00Z"), "America/Los_Angeles")).toBe("Sun, Nov 15, 1:25 PM PST");
  });

  it("returns null for a time it can't read and survives an unknown zone", () => {
    expect(formatDayTimeWithZone("not a date", "America/Los_Angeles")).toBeNull();
    expect(formatDayTimeWithZone(KICKOFF, "Not/AZone")).toMatch(/^Sun, Oct 2[56], \d{1,2}:00 [AP]M \S+$/);
  });
});

describe("formatClockWithZone and formatStampWithZone", () => {
  it("label the zone on a bare clock time and on a full stamp", () => {
    expect(formatClockWithZone("2026-10-25T20:05:00Z", "America/New_York")).toBe("4:05 PM EDT");
    expect(formatStampWithZone("2026-10-25T20:05:00Z", "America/Denver")).toBe("10/25/2026, 2:05 PM MDT");
    expect(formatClockWithZone(Number.NaN, "America/New_York")).toBeNull();
  });

  it("writes a slate kickoff as weekday and time", () => {
    const thursdayNight = Date.parse("2026-10-23T00:15:00Z");
    expect(formatWeekdayTimeWithZone(thursdayNight, "America/Los_Angeles")).toBe("Thu 5:15 PM PDT");
    expect(formatWeekdayTimeWithZone(thursdayNight, "America/New_York")).toBe("Thu 8:15 PM EDT");
  });
});
