/** Explain an ungraded week: he either did not play, or a played week's stats are not usable. */
export function missingPropWeekLabel(
  week: number,
  playedWeeks: ReadonlySet<number>,
): string {
  return playedWeeks.has(week) ? "stats unavailable" : "no game";
}

/** Stable React Query freshness for the prop board (hit grading uses this week's line). */
export function propHistoryRefreshOptions(healthyStaleTime: number) {
  return {
    staleTime: healthyStaleTime,
    refetchInterval: false as const,
  };
}

/**
 * One week of a prop's history in words, for the readout under the bars and
 * the bars' screen-reader value: "W7: 68.5, over the 55.5 line".
 * `format` is the board's number formatter, so the readout matches the table.
 */
export function propWeekReadout(
  week: number,
  cell: { actual: number; line: number; result: "over" | "under" | "push" } | undefined,
  playedWeeks: ReadonlySet<number>,
  format: (value: number) => string,
): string {
  if (!cell) return `W${week}: ${missingPropWeekLabel(week, playedWeeks)}`;
  const verdict = cell.result === "over" ? "over" : cell.result === "under" ? "under" : "a push on";
  return `W${week}: ${format(cell.actual)}, ${verdict} the ${format(cell.line)} line`;
}

/** The week the readout opens on: the latest graded week, else the latest week shown. */
export function defaultPropHistoryWeek(weeks: readonly number[], gradedWeeks: ReadonlySet<number>): number | null {
  for (let index = weeks.length - 1; index >= 0; index -= 1) {
    const week = weeks[index];
    if (week !== undefined && gradedWeeks.has(week)) return week;
  }
  return weeks[weeks.length - 1] ?? null;
}

/** Which week a tap at `offset` px into a strip `width` px wide lands on. */
export function propHistoryWeekAt(weeks: readonly number[], offset: number, width: number): number | null {
  if (weeks.length === 0 || !(width > 0)) return null;
  const index = Math.min(weeks.length - 1, Math.max(0, Math.floor((offset / width) * weeks.length)));
  return weeks[index] ?? null;
}
