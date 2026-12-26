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

  it("caps an explosive percent at 999", () => {
    expect(movementPercent(10000, 9999)).toBe(999);
    expect(movementPercent(2000, 1000)).toBe(100);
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

  it("decodes curly quotes, dashes and ellipses", () => {
    expect(decodeHtmlEntities("&ldquo;It&rsquo;s fine&rdquo; &mdash; really&hellip; 10&ndash;12 &lsquo;ok&rsquo;"))
      .toBe("\u201CIt\u2019s fine\u201D \u2014 really\u2026 10\u201312 \u2018ok\u2019");
  });

  it("decodes numeric entities, decimal and hex", () => {
    expect(decodeHtmlEntities("it&#8217;s &#x2014; &#128512;")).toBe("it\u2019s \u2014 \u{1F600}");
  });

  it("does not double-decode an escaped entity", () => {
    expect(decodeHtmlEntities("&amp;rsquo; and &amp;#39;")).toBe("&rsquo; and &#39;");
  });

  it("leaves plain text and unknown entities alone", () => {
    expect(decodeHtmlEntities("Q&A with the &unknown; crew")).toBe("Q&A with the &unknown; crew");
  });
});
