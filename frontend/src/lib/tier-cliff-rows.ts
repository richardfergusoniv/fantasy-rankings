/**
 * Rows for the tier-cliff list: the first `limit` players by rank, each with the
 * drop in projected points to the next-ranked player. The drop is measured on the
 * whole list, so the last row shown still compares with the player just below it.
 */
export function tierCliffRows<T extends { x: number; y: number }>(data: readonly T[], limit: number): { rows: T[]; gaps: number[] } {
  const ordered = data.slice().sort((a, b) => a.x - b.x);
  const rows = ordered.slice(0, limit);
  const gaps = rows.map((row, index) => Math.max(0, row.y - (ordered[index + 1]?.y ?? row.y)));
  return { rows, gaps };
}
