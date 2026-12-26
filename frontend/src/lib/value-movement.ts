import { formatPercent } from "./format-number";

/**
 * A season value's 30-day move as a percent of its prior value. Returns null
 * when there is no change record, and null when the prior value is zero or
 * negative: a percent off no meaningful base is noise, not an infinite gain.
 */
export function movementPercent(value: number, change: number | null): number | null {
  if (change === null) return null;
  const priorValue = value - change;
  if (priorValue <= 0) return null;
  // Cap the display percent: a tiny prior value makes the raw ratio explode
  // (the move bar already saturates far below this).
  return Math.min(999, (change / priorValue) * 100);
}

export function movementLabel(percent: number | null): string {
  if (percent === null) return "No 30-day history";
  if (!Number.isFinite(percent)) return "Up from zero over 30 days";
  return `${formatPercent(percent, { sign: "exceptZero" })} over 30 days`;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  nbsp: " ",
  rsquo: "\u2019",
  lsquo: "\u2018",
  ldquo: "\u201C",
  rdquo: "\u201D",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
};

/**
 * News text arrives from feeds that leave HTML entities in it; decode the
 * common named ones plus numeric (decimal and hex) entities for display.
 * One pass only, so an escaped entity like &amp;rsquo; stays literal text
 * instead of double-decoding, and unknown entities are left alone.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (entity, body: string) => {
    if (body.startsWith("#")) {
      const codePoint = body[1] === "x" || body[1] === "X"
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff
        || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
      return String.fromCodePoint(codePoint);
    }
    return HTML_ENTITY_MAP[body] ?? entity;
  });
}
