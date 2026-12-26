/**
 * Display state for a waiver row's Sleeper adds in the last 24 hours.
 * The trending source only reports the fetched top list, so a missing
 * count (null or undefined) is unknown, not a confirmed zero. Only an
 * explicit zero from the source may read as no adds.
 */
export type RankingAddsState =
  | { kind: "positive"; adds: number }
  | { kind: "zero"; label: "No adds"; title: string }
  | { kind: "unknown"; label: "Adds n/a"; title: string };

export function rankingAddsState(adds: number | null | undefined): RankingAddsState {
  if (typeof adds === "number" && Number.isFinite(adds) && adds > 0) {
    return { kind: "positive", adds };
  }
  if (adds === 0) {
    return { kind: "zero", label: "No adds", title: "No Sleeper adds in the last 24 hours" };
  }
  return {
    kind: "unknown",
    label: "Adds n/a",
    title: "Sleeper adds unavailable for the last 24 hours: outside the fetched trending list, or the trending data could not be loaded",
  };
}
