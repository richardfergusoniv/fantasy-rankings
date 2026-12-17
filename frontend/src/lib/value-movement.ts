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
  return (change / priorValue) * 100;
}

export function movementLabel(percent: number | null): string {
  if (percent === null) return "No 30-day history";
  if (!Number.isFinite(percent)) return "Up from zero over 30 days";
  return `${formatPercent(percent, { sign: "exceptZero" })} over 30 days`;
}

const HTML_ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": "\"",
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};

/** News text arrives from feeds that leave HTML entities in it; decode the common ones for display. */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|apos|nbsp);|&#39;/g, (entity) => HTML_ENTITY_MAP[entity] ?? entity);
}
