import { PROP_POSITIONS, type PropPosition } from "../../../api/_lib/prop-line-reads";

/**
 * The props board's filterable positions are PROP_POSITIONS (QB, RB, WR,
 * TE, K, DEF). Lines also arrive for players at other positions, mostly
 * individual defenders (LB, CB, DE, ...) carrying sack and tackle props.
 * The game lines panel used to coerce every unmapped position to "WR",
 * which mislabeled defenders as receivers, let them into the WR filter and
 * its stat list, and matched them against rosters as WRs. Unmapped lines
 * now keep their raw position as the display label and are visible only in
 * the All view: they never satisfy a position filter.
 */

/** The filter code for a raw position, or null when it is not filterable. */
export function propPositionFilterCode(value: string | null | undefined): PropPosition | null {
  if (!value) return null;
  return (PROP_POSITIONS as readonly string[]).includes(value) ? (value as PropPosition) : null;
}

/** The label a board row carries: the filter code, else the raw position. */
export function propPositionLabel(value: string | null | undefined): string | null {
  const code = propPositionFilterCode(value);
  if (code) return code;
  const raw = value?.trim().toUpperCase();
  return raw ? raw : null;
}

/** Whether a line with this raw position belongs under the active filter. */
export function matchesPropPositionFilter(
  value: string | null | undefined,
  active: PropPosition | "ALL",
): boolean {
  return active === "ALL" || propPositionFilterCode(value) === active;
}

/**
 * The board carries one stat id, "sacks", for two different markets: a
 * quarterback's row is sacks taken, every other row is sacks recorded.
 * The stat filter and the row label split them, so a Sacks filter never
 * mixes the two. The filter key for the QB market is "sacks_taken";
 * every other stat keys by its own id.
 */
export function propStatFilterKey(stat: string, position: string | null | undefined): string {
  return stat === "sacks" && position?.trim().toUpperCase() === "QB" ? "sacks_taken" : stat;
}

/** The stat label a board row or filter option carries for this position. */
export function propStatLabelForPosition(
  stat: string,
  position: string | null | undefined,
  fallback: string,
): string {
  if (stat !== "sacks") return fallback;
  return propStatFilterKey(stat, position) === "sacks_taken" ? "Sacks taken" : "Sacks";
}

/** Whether a line belongs under the active stat filter key. */
export function matchesPropStatFilter(
  stat: string,
  position: string | null | undefined,
  active: string,
): boolean {
  return active === "ALL" || propStatFilterKey(stat, position) === active;
}
