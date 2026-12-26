/**
 * Clock times as the reader's device shows them, always with a short zone name
 * ("1:00 PM PDT"), so a kickoff, a news stamp and a sync note agree with each
 * other and with the phone's own clock. Every helper takes an optional IANA
 * zone; leaving it out uses the device zone. Tests pass one in.
 */

type TimeInput = number | string | Date;

function formatWith(value: TimeInput, options: Intl.DateTimeFormatOptions, timeZone?: string): string | null {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { ...options, timeZoneName: "short", timeZone }).format(date);
  } catch {
    // An unknown zone name falls back to the device zone rather than throwing in render.
    return new Intl.DateTimeFormat("en-US", { ...options, timeZoneName: "short" }).format(date);
  }
}

/** "Sun, Oct 26, 1:00 PM PDT": a kickoff or an older news stamp. Null when the time can't be read. */
export function formatDayTimeWithZone(value: TimeInput, timeZone?: string): string | null {
  return formatWith(value, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }, timeZone);
}

/** "Thu 5:15 PM PDT": a kickoff inside one week's slate, where the date is implied. */
export function formatWeekdayTimeWithZone(value: TimeInput, timeZone?: string): string | null {
  // Intl puts a comma after the weekday once a zone name is asked for; the slate tiles are narrow, so drop it.
  return formatWith(value, { weekday: "short", hour: "numeric", minute: "2-digit" }, timeZone)?.replace(/^(\p{L}+),/u, "$1") ?? null;
}

/** "1:05 PM PDT": a time today, such as the last successful sync. */
export function formatClockWithZone(value: TimeInput, timeZone?: string): string | null {
  return formatWith(value, { hour: "numeric", minute: "2-digit" }, timeZone);
}

/** "10/26/2026, 1:05 PM PDT": a full stamp for a tooltip or a data note. */
export function formatStampWithZone(value: TimeInput, timeZone?: string): string | null {
  return formatWith(value, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" }, timeZone);
}
