import { describe, expect, it } from "vitest";
import { effectiveRankingPosition, positionFilterTabAriaLabel, positionFilterTabLabel, rankingPositionFilter } from "./position-filter-labels";

describe("positionFilterTabLabel", () => {
  it("keeps position codes uppercase and shortens rookies to ROOK", () => {
    expect(positionFilterTabLabel("QB")).toBe("QB");
    expect(positionFilterTabLabel("RB")).toBe("RB");
    expect(positionFilterTabLabel("WR")).toBe("WR");
    expect(positionFilterTabLabel("TE")).toBe("TE");
    expect(positionFilterTabLabel("ALL")).toBe("ALL");
    expect(positionFilterTabLabel("FLEX")).toBe("FLEX");
    expect(positionFilterTabLabel("DEF")).toBe("DST");
    expect(positionFilterTabLabel("ROOKIES")).toBe("ROOK");
  });
});

describe("positionFilterTabAriaLabel", () => {
  it("keeps the full Rookies name for assistive tech", () => {
    expect(positionFilterTabAriaLabel("ROOKIES")).toBe("Rookies");
    expect(positionFilterTabAriaLabel("QB")).toBeUndefined();
    expect(positionFilterTabAriaLabel("DEF")).toBeUndefined();
  });
});

describe("rankingPositionFilter", () => {
  const basePositions = ["QB", "RB", "WR", "TE", "K", "DEF"] as const;
  const filter = (overrides: Partial<Parameters<typeof rankingPositionFilter>[0]> = {}) => rankingPositionFilter({
    basePositions,
    seasonLong: false,
    dynasty: false,
    showSuper: true,
    searching: false,
    ...overrides,
  });

  it("keeps every chip enabled in the weekly view", () => {
    const { options, selectablePositions } = filter();
    expect(options.map((option) => option.value)).toEqual(["QB", "RB", "WR", "TE", "K", "DEF", "FLEX", "SUPER"]);
    expect(options.every((option) => !option.disabled)).toBe(true);
    expect(selectablePositions).toEqual(options.map((option) => option.value));
  });

  it("keeps K and DST in the row disabled in season long, with ALL added", () => {
    const { options, selectablePositions } = filter({ seasonLong: true });
    expect(options.map((option) => option.value)).toEqual(["QB", "RB", "WR", "TE", "K", "DEF", "ALL", "FLEX", "SUPER"]);
    expect(options.filter((option) => option.disabled).map((option) => option.value)).toEqual(["K", "DEF"]);
    expect(options.find((option) => option.value === "K")?.ariaLabel).toBe("K, not available in season long rankings");
    expect(options.find((option) => option.value === "DEF")?.ariaLabel).toBe("DST, not available in season long rankings");
    expect(selectablePositions).toEqual(["QB", "RB", "WR", "TE", "ALL", "FLEX", "SUPER"]);
  });

  it("disables the whole row while searching without changing the selectable set", () => {
    const weekly = filter();
    const searching = filter({ searching: true });
    expect(searching.options.map((option) => option.value)).toEqual(weekly.options.map((option) => option.value));
    expect(searching.options.every((option) => option.disabled)).toBe(true);
    expect(searching.options[0]?.ariaLabel).toBe("QB, unavailable while searching all positions");
    expect(searching.selectablePositions).toEqual(weekly.selectablePositions);
  });

  it("adds ROOK only at the dynasty horizon and omits SUPER when the league hides it", () => {
    expect(filter({ seasonLong: true, dynasty: true, showSuper: false }).options.map((option) => option.value))
      .toEqual(["QB", "RB", "WR", "TE", "K", "DEF", "ALL", "FLEX", "ROOKIES"]);
  });

  it("never leaves a league without K or DST chips it never had", () => {
    const { options } = filter({ basePositions: ["QB", "RB", "WR", "TE"], seasonLong: true });
    expect(options.map((option) => option.value)).toEqual(["QB", "RB", "WR", "TE", "ALL", "FLEX", "SUPER"]);
    expect(options.every((option) => !option.disabled)).toBe(true);
  });
});

describe("effectiveRankingPosition", () => {
  it("clamps a position the horizon disables to the first selectable chip", () => {
    const { selectablePositions } = rankingPositionFilter({
      basePositions: ["QB", "RB", "WR", "TE", "K", "DEF"],
      seasonLong: true,
      dynasty: false,
      showSuper: false,
      searching: false,
    });
    expect(effectiveRankingPosition("DEF", selectablePositions)).toBe("QB");
    expect(effectiveRankingPosition("K", selectablePositions)).toBe("QB");
    expect(effectiveRankingPosition("ALL", selectablePositions)).toBe("ALL");
    expect(effectiveRankingPosition("RB", selectablePositions)).toBe("RB");
  });
});
