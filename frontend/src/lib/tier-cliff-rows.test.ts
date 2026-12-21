import { describe, expect, it } from "vitest";
import { tierCliffRows } from "./tier-cliff-rows";

describe("tierCliffRows", () => {
  it("measures the last shown row against the next player beyond the limit", () => {
    const data = [{ x: 3, y: 10 }, { x: 1, y: 20 }, { x: 2, y: 15 }, { x: 4, y: 4 }];
    const { rows, gaps } = tierCliffRows(data, 3);
    expect(rows.map((row) => row.x)).toEqual([1, 2, 3]);
    expect(gaps).toEqual([5, 5, 6]);
  });

  it("gives the final player no drop and never a negative one", () => {
    const { gaps } = tierCliffRows([{ x: 1, y: 8 }, { x: 2, y: 9 }, { x: 3, y: 2 }], 24);
    expect(gaps).toEqual([0, 7, 0]);
  });
});
