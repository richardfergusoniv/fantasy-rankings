/**
 * News timestamp labels. Kept free of React/UI imports so vitest can cover them.
 * Absolute stamps use the device time zone and name it ("Thu, Oct 1, 11:00 AM PDT"),
 * the same way kickoffs do, so ticker, player-card, and news-modal labels match.
 */
import { formatDayTimeWithZone } from "./lib/format-time";

/** `timeZone` is an IANA name; left out, the device zone is used. */
export function newsAbsoluteTimeLabel(value: string, timeZone?: string): string {
  return formatDayTimeWithZone(value, timeZone) ?? "Recent";
}

/** Relative time ("just now" / "5m ago" / "3h ago"); older falls back to the absolute stamp. */
export function newsRelativeTimeLabel(value: string, nowMs = Date.now(), timeZone?: string): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return "Recent";
  const diffMs = Math.max(0, nowMs - time);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return newsAbsoluteTimeLabel(value, timeZone);
}

/** Same relative/absolute treatment for every news source (article, X, Sleeper). */
export function newsItemTimeLabel(
  item: { source?: string | null; sourcePublishedAt?: string | null },
  nowMs = Date.now(),
  timeZone?: string,
): string {
  if (!item.sourcePublishedAt) return "Recent";
  return newsRelativeTimeLabel(item.sourcePublishedAt, nowMs, timeZone);
}
