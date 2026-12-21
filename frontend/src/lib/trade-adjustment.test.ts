import { describe, expect, it } from "vitest";
import { adjustedReceivedTotals, waiverAdjustments } from "./trade-adjustment";
import type { TradeAsset } from "../dashboard-types";

function asset(value: number): TradeAsset {
  return { playerId: `p-${value}-${Math.random()}`, name: "Asset", value } as TradeAsset;
}

function assets(...values: number[]): TradeAsset[] {
  return values.map(asset);
}

describe("waiverAdjustments (FantasyCalc trade adjustment)", () => {
  it("is zero for equal piece counts and empty sides", () => {
    expect(waiverAdjustments(assets(100, 200), assets(300, 400))).toEqual({ give: 0, get: 0 });
    expect(waiverAdjustments([], assets(300))).toEqual({ give: 0, get: 0 });
    expect(waiverAdjustments(assets(300), [])).toEqual({ give: 0, get: 0 });
  });

  it("credits the fewer-piece side ~70% of the other side's cheapest piece, capped near 753", () => {
    // 1-for-2: give sends 1 piece, get sends 2 (cheapest 2,000 -> capped).
    const result = waiverAdjustments(assets(9_000), assets(2_000, 5_000));
    expect(result.give).toBe(753);
    expect(result.get).toBe(0);
    // A cheap throw-in credits its 70% instead of the cap.
    const cheap = waiverAdjustments(assets(9_000), assets(500, 5_000));
    expect(cheap.give).toBe(Math.floor(500 * 0.6982));
  });

  it("credits once per extra piece, cheapest first", () => {
    // 1-for-3: gap 2, cheapest two pieces of the larger side.
    const result = waiverAdjustments(assets(10_000), assets(100, 400, 6_000));
    expect(result.give).toBe(Math.floor(100 * 0.6982) + Math.floor(400 * 0.6982));
    expect(result.get).toBe(0);
    // Symmetric: the credit follows whichever side sends fewer.
    const flipped = waiverAdjustments(assets(100, 400, 6_000), assets(10_000));
    expect(flipped.get).toBe(result.give);
    expect(flipped.give).toBe(0);
  });
});

describe("adjustedReceivedTotals (trade history winner)", () => {
  it("matches the trade dialog for an uneven two-team trade", () => {
    // A received one 5,000 player; B received 4,000 + 1,200. Raw totals say B, the dialog says A by 553.
    const aReceived = assets(5000);
    const bReceived = assets(4000, 1200);
    const dialog = waiverAdjustments(bReceived, aReceived);
    expect(adjustedReceivedTotals([aReceived, bReceived])).toEqual([5000 + dialog.get, 5200 + dialog.give]);
    expect(adjustedReceivedTotals([aReceived, bReceived])).toEqual([5753, 5200]);
    expect(adjustedReceivedTotals([bReceived, aReceived])).toEqual([5200, 5753]);
  });

  it("leaves even piece counts and trades with more than two teams unadjusted", () => {
    expect(adjustedReceivedTotals([assets(100, 200), assets(300, 400)])).toEqual([300, 700]);
    expect(adjustedReceivedTotals([assets(5000), assets(4000, 1200), assets(10)])).toEqual([5000, 5200, 10]);
  });
});
