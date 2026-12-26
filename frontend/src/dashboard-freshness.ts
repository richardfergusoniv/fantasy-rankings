/**
 * Freshness/status model for the dashboard (the partial-data notes under the
 * header use it).
 *
 * The API already records `status: "partial"`, `sourceErrors`, `asOf` (our
 * build time), `rankingsAsOf` (projection snapshot time), and
 * `fantasyCalcAsOf` (market value pull time). This module turns that into the
 * compact labels the shell shows, so stale/partial data never appears without
 * an explanation. Kept free of React so vitest can cover the source-failure
 * cases without mounting the app.
 */

/** Minimal shape — anything with these fields works (Dashboard satisfies it). */
export type FreshnessInput = {
  status: "ok" | "partial";
  /** Our build/snapshot time (ISO). */
  asOf: string;
  /** Projection-source snapshot time, when known (ISO). */
  rankingsAsOf: string | null;
  /** FantasyCalc market-value pull time, when known (ISO). */
  fantasyCalcAsOf: string | null;
  /** Backend explanations of what is unavailable or fell back. */
  sourceErrors: string[];
};

export type DashboardFreshness = {
  /** "Updated 3m ago" — our build/snapshot time, null when asOf is unparsable. */
  updatedLabel: string | null;
  /** Underlying source times, e.g. ["Rankings Oct 24", "Values Oct 23"]. */
  sourceLabels: string[];
  /** True when the build recorded partial failures. */
  partial: boolean;
  /** What is unavailable / fell back, straight from the build. */
  notes: string[];
};

/** "Oct 24", or "Oct 24, 2025" when it isn't the current year (old data must look old). */
function shortDate(value: string, nowMs: number): string | null {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  const sameYear = new Date(time).getFullYear() === new Date(nowMs).getFullYear();
  return new Intl.DateTimeFormat(undefined, sameYear
    ? { month: "short", day: "numeric" }
    : { month: "short", day: "numeric", year: "numeric" }).format(time);
}

/** "just now" / "3m ago" / "2h ago" / "Oct 24": how old the data is, null when asOf is unparsable. */
export function dataAgeLabel(asOf: string, nowMs: number): string | null {
  const time = new Date(asOf).getTime();
  if (!Number.isFinite(time)) return null;
  const diffMs = Math.max(0, nowMs - time);
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return shortDate(asOf, nowMs);
}

/** "Updated just now" / "Updated Nm ago" / "Updated Nh ago" / "Updated Oct 24". */
export function updatedAgoLabel(asOf: string, nowMs: number): string | null {
  const age = dataAgeLabel(asOf, nowMs);
  return age ? `Updated ${age}` : null;
}

/** "3:42 PM" for today's data, "Oct 24, 3:42 PM" for older data (old data must look old). */
export function dataTimeLabel(value: string | number, nowMs: number): string | null {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return null;
  const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(time);
  const sameDay = new Date(time).toDateString() === new Date(nowMs).toDateString();
  if (sameDay) return clock;
  const day = shortDate(new Date(time).toISOString(), nowMs);
  return day ? `${day}, ${clock}` : clock;
}

/** How the last refresh ended; null before the first one and while one runs. */
export type RefreshOutcome =
  /** `atMs` is when the data now on screen was built. */
  | { status: "updated"; atMs: number }
  /** `online` is the browser's own report when the refresh failed. */
  | { status: "failed"; online: boolean }
  | null;

/**
 * What to tell the user when a refresh fails while older data is still on
 * screen: what went wrong, and how old what they are looking at is.
 */
export function refreshFailureMessage(input: { online: boolean; asOf: string | null; nowMs: number }): string {
  const lead = input.online ? "Couldn’t refresh." : "You’re offline.";
  const when = input.asOf ? dataTimeLabel(input.asOf, input.nowMs) : null;
  if (when) return `${lead} Showing data from ${when}.`;
  return input.online ? `${lead} Try again in a minute.` : `${lead} Reconnect, then try again.`;
}

/** The same failure when there is no data to fall back on (the full-page "Try again" screen). */
export function loadFailureMessage(online: boolean): string {
  return online ? "Still couldn’t load your data. Try again in a minute." : "You’re offline. Reconnect, then try again.";
}

/**
 * The refresh button's spoken status: "Refreshing…" while it runs, then the
 * result. Empty when there is nothing to report.
 */
export function refreshAnnouncement(input: { refreshing: boolean; outcome: RefreshOutcome; asOf: string | null; nowMs: number }): string {
  if (input.refreshing) return "Refreshing…";
  if (!input.outcome) return "";
  if (input.outcome.status === "failed") return refreshFailureMessage({ online: input.outcome.online, asOf: input.asOf, nowMs: input.nowMs });
  const when = dataTimeLabel(input.outcome.atMs, input.nowMs);
  return when ? `Updated ${when}` : "Updated";
}

export function dashboardFreshness(input: FreshnessInput, nowMs: number): DashboardFreshness {
  const sourceLabels: string[] = [];
  const rankingsWhen = input.rankingsAsOf ? shortDate(input.rankingsAsOf, nowMs) : null;
  const calcWhen = input.fantasyCalcAsOf ? shortDate(input.fantasyCalcAsOf, nowMs) : null;
  if (rankingsWhen) sourceLabels.push(`Rankings ${rankingsWhen}`);
  if (calcWhen) sourceLabels.push(`Values ${calcWhen}`);
  return {
    updatedLabel: updatedAgoLabel(input.asOf, nowMs),
    sourceLabels,
    partial: input.status === "partial" || input.sourceErrors.length > 0,
    notes: input.sourceErrors,
  };
}
