import { describe, expect, it } from "vitest";
import {
  depthChange,
  fantasySosRanksForTeam,
  points,
  positionalSosRank,
  leagueRank,
  rankAgainst,
  rankAmong,
  shortLeagueName,
  rankToneClassName,
  segmentOptionsSignature,
  segmentThumbGeometry,
  segmentThumbShouldSnap,
  sosToneFromRank,
  type SegmentOption,
  type StrengthOfScheduleEntryLike,
} from "./shared";

describe("points", () => {
  it("shows two decimals, and an em dash when the score is missing", () => {
    expect(points(12)).toBe("12.00");
    expect(points(9.25)).toBe("9.25");
    expect(points(null)).toBe("—");
  });
});

describe("segmentThumbGeometry", () => {
  it("matches the active button box exactly, even with unequal track widths", () => {
    // Fit-content horizon control: This week is narrower than Season long, so
    // an equal share of the track would end inside the Season long label.
    expect(segmentThumbGeometry({ offsetLeft: 2, offsetWidth: 74 })).toEqual({ left: 2, width: 74 });
    expect(segmentThumbGeometry({ offsetLeft: 76, offsetWidth: 96 })).toEqual({ left: 76, width: 96 });
  });

  it("is null with no button or an unmeasured button", () => {
    expect(segmentThumbGeometry(null)).toBeNull();
    expect(segmentThumbGeometry(undefined)).toBeNull();
    expect(segmentThumbGeometry({ offsetLeft: 0, offsetWidth: 0 })).toBeNull();
    expect(segmentThumbGeometry({ offsetLeft: Number.NaN, offsetWidth: 40 })).toBeNull();
  });
});

describe("segmentOptionsSignature", () => {
  const week: Array<SegmentOption<string>> = [
    { value: "QB", label: "QB" },
    { value: "K", label: "K" },
    { value: "DEF", label: "DST" },
    { value: "FLEX", label: "FLEX" },
  ];

  it("changes when options are added, relabeled or disabled", () => {
    const signature = segmentOptionsSignature(week);
    expect(segmentOptionsSignature(week)).toBe(signature);
    expect(segmentOptionsSignature([...week, { value: "ALL", label: "ALL" }])).not.toBe(signature);
    expect(segmentOptionsSignature(week.map((option) => option.value === "DEF" ? { ...option, label: "DEF" } : option))).not.toBe(signature);
    expect(segmentOptionsSignature(week.map((option) => option.value === "K" ? { ...option, disabled: true } : option))).not.toBe(signature);
    expect(segmentOptionsSignature([...week].reverse())).not.toBe(signature);
  });

  it("ignores aria label wording, which does not move any track", () => {
    expect(segmentOptionsSignature(week.map((option) => ({ ...option, ariaLabel: `${option.label} filter` })))).toBe(segmentOptionsSignature(week));
  });
});

describe("segmentThumbShouldSnap", () => {
  it("snaps on first measure and on an option set change, slides within a set", () => {
    expect(segmentThumbShouldSnap(null, "week")).toBe(true);
    expect(segmentThumbShouldSnap("week", "season-long")).toBe(true);
    expect(segmentThumbShouldSnap("week", "week")).toBe(false);
  });
});

describe("shortLeagueName", () => {
  it("shortens the known long league titles and leaves other names as written", () => {
    expect(shortLeagueName("Tits Out for The Ladz XII (TWELVE😤)")).toBe("Ladz XII");
    expect(shortLeagueName("C2C. The real superconference")).toBe("C2C Superconference");
    expect(shortLeagueName("Dynastical Cucks")).toBe("Dynastical Cucks");
  });
});

const sosFixture: StrengthOfScheduleEntryLike = {
  table: {
    NO: {
      QB: { rank: 12 },
      RB: { rank: 7 },
      WR: { rank: 18 },
      TE: { rank: 9 },
    },
    DAL: {
      QB: { rank: 28 },
      RB: { rank: 15 },
      WR: { rank: 22 },
      TE: { rank: 25 },
    },
  },
};

describe("positionalSosRank", () => {
  it("returns the opponent positional fantasy SOS rank for skill positions", () => {
    expect(positionalSosRank(sosFixture, "NO", "RB")).toBe(7);
    expect(positionalSosRank(sosFixture, "DAL", "QB")).toBe(28);
    expect(positionalSosRank(sosFixture, "NO", "K")).toBeNull();
    expect(positionalSosRank(undefined, "NO", "RB")).toBeNull();
  });
});

describe("sosToneFromRank", () => {
  it("marks soft 1–10 and tough 23–32", () => {
    expect(sosToneFromRank(7)).toBe(" sos-soft");
    expect(sosToneFromRank(28)).toBe(" sos-tough");
    expect(sosToneFromRank(14)).toBe("");
    expect(sosToneFromRank(null)).toBe("");
  });
});

describe("rankToneClassName", () => {
  it("reuses the soft and tough matchup cutoffs", () => {
    expect(rankToneClassName(7)).toBe("rank-tone sos-soft");
    expect(rankToneClassName(28)).toBe("rank-tone sos-tough");
    expect(rankToneClassName(14)).toBe("rank-tone");
    expect(rankToneClassName(null)).toBe("rank-tone");
  });
});

describe("rankAmong", () => {
  it("ranks higher-is-better with ties sharing the best rank", () => {
    expect(rankAmong([10, 30, 20], 30)).toBe(1);
    expect(rankAmong([10, 30, 20], 10)).toBe(3);
    expect(rankAmong([10, 10, 4], 10)).toBe(1);
  });

  it("ranks lower-is-better so the smallest value is rank 1", () => {
    expect(rankAmong([8, 1, 4], 1, false)).toBe(1);
    expect(rankAmong([8, 1, 4], 8, false)).toBe(3);
  });

  it("returns null when the value is missing or not in the set", () => {
    expect(rankAmong([1, 2], null)).toBeNull();
    expect(rankAmong([], 4)).toBeNull();
    expect(rankAmong([1, 2], 9)).toBeNull();
  });
});

describe("leagueRank", () => {
  it("ranks fewer penalties per game as better", () => {
    const penalties = [6.2, 4.1, 8.0, 5.5];
    expect(leagueRank(penalties, 4.1, false)).toBe(1);
    expect(leagueRank(penalties, 5.5, false)).toBe(2);
    expect(leagueRank(penalties, 8.0, false)).toBe(4);
  });

  it("shares the best rank when penalty rates tie", () => {
    expect(leagueRank([4.1, 4.1, 7.0], 4.1, false)).toBe(1);
  });

  it("stays unranked when fewer than two teams have a value", () => {
    expect(leagueRank([6.2], 6.2, false)).toBeNull();
    expect(leagueRank([], 6.2, false)).toBeNull();
    expect(leagueRank([Number.NaN, 6.2], 6.2, false)).toBeNull();
    expect(leagueRank([4.1, 6.2], null, false)).toBeNull();
  });
});

describe("rankAgainst", () => {
  it("ranks a value that is not already in the peer set", () => {
    expect(rankAgainst([10, 30], 20)).toBe(2);
    expect(rankAgainst([10, 30], 40)).toBe(1);
  });

  it("ranks lower-is-better and shares ties", () => {
    expect(rankAgainst([0.4, 1.2, 0.8], 0.4, false)).toBe(1);
    expect(rankAgainst([0.4, 1.2, 0.8], 1.2, false)).toBe(3);
    expect(rankAgainst([1.0, 1.0, 2.0], 1.0, false)).toBe(1);
  });

  it("stays unranked without two comparable values", () => {
    expect(rankAgainst([], 5)).toBeNull();
    expect(rankAgainst([Number.NaN], 5)).toBeNull();
    expect(rankAgainst([10, 20], null)).toBeNull();
    expect(rankAgainst([10, 20], Number.NaN)).toBeNull();
  });
});

describe("fantasySosRanksForTeam", () => {
  it("returns all four positional ranks for a team defense row", () => {
    expect(fantasySosRanksForTeam(sosFixture, "NO")).toEqual({
      QB: 12,
      RB: 7,
      WR: 18,
      TE: 9,
    });
    expect(fantasySosRanksForTeam(sosFixture, "SEA")).toEqual({
      QB: null,
      RB: null,
      WR: null,
      TE: null,
    });
  });
});

describe("depthChange", () => {
  it("reports a move up the chart with the old rank", () => {
    expect(depthChange({ position: "WR", rank: 1 }, { position: "WR", rank: 2 })).toEqual({ direction: "up", position: "WR", from: 2 });
  });

  it("reports a move down", () => {
    expect(depthChange({ position: "RB", rank: 2 }, { position: "RB", rank: 1 })).toEqual({ direction: "down", position: "RB", from: 1 });
  });

  it("is null when the rank held, he was unlisted, or the position changed", () => {
    expect(depthChange({ position: "WR", rank: 1 }, { position: "WR", rank: 1 })).toBeNull();
    expect(depthChange({ position: "WR", rank: 1 }, undefined)).toBeNull();
    expect(depthChange(undefined, { position: "WR", rank: 1 })).toBeNull();
    expect(depthChange({ position: "TE", rank: 1 }, { position: "WR", rank: 3 })).toBeNull();
  });
});
