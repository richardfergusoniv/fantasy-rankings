import { describe, expect, it } from "vitest";
import { decodeHtmlEntities, movementPercent } from "./lib/value-movement";

describe("movementPercent", () => {
  it("computes the percent change against the prior value", () => {
    expect(movementPercent(150, 50)).toBe(50);
    expect(movementPercent(50, -50)).toBe(-50);
  });

  it("returns null when there is no change record", () => {
    expect(movementPercent(100, null)).toBeNull();
  });

  it("returns null instead of an infinite percent when the prior value is zero", () => {
    expect(movementPercent(290, 290)).toBeNull();
    expect(movementPercent(0, 0)).toBeNull();
  });
});

describe("decodeHtmlEntities", () => {
  it("decodes the entities feeds leave in news text", () => {
    expect(decodeHtmlEntities('Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s')).toBe('Tom & Jerry <3 "hi" it\'s');
  });

  it("leaves plain text and unknown entities alone", () => {
    expect(decodeHtmlEntities("Q&A with the &unknown; crew")).toBe("Q&A with the &unknown; crew");
  });
});
