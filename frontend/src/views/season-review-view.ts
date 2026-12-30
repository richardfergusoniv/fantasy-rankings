import type { LossCause, ReviewPickup, SeasonReview, SeedClass } from "../../../api/_lib/season-review";

/** The verdict in words, e.g. "Mostly unlucky". */
export function verdictHeadline(label: SeasonReview["verdict"]["label"]): string {
  switch (label) {
    case "incomplete": return "Incomplete review";
    case "manager": return "Mostly lineup and waiver calls";
    case "unlucky": return "Mostly unlucky";
    case "mixed": return "Some of both";
  }
}

/** "1 of 6 losses fixable"; a season with no losses says so. */
export function verdictCounts(verdict: Pick<SeasonReview["verdict"], "losses" | "fixable">): string {
  if (verdict.losses === 0) return "No losses";
  return `${verdict.fixable} of ${verdict.losses} ${verdict.losses === 1 ? "loss" : "losses"} fixable`;
}

export const CAUSE_LABELS: Record<LossCause, string> = {
  unknown: "Incomplete data",
  fixable: "Fixable",
  pickup: "Fixable with a pickup",
  busted: "Starters busted",
  opponent: "Opponent boomed",
  outmatched: "Outmatched",
};

export function seedClassLabel(seedClass: SeedClass): string {
  return seedClass === "bye" ? "Bye" : seedClass === "in" ? "In playoffs" : "Missed playoffs";
}

/** "+11.2" / "−3.4" / "0.0", one decimal, with a real minus sign. */
export function signedPoints(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  if (rounded === 0) return "0.0";
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(1)}`;
}

export function onePoint(value: number): string {
  return (Math.round(value * 10) / 10).toFixed(1);
}

/** "Wk 15" or "Wk 16–17" for a two-week round. */
export function weeksLabel(weeks: readonly number[]): string {
  if (weeks.length === 0) return "";
  return weeks.length === 1 ? `Wk ${weeks[0]}` : `Wk ${weeks[0]}–${weeks[weeks.length - 1]}`;
}

/** Round names counted back from the final: Final, Semifinal, Quarterfinal, then "Round n". */
export function roundLabel(round: number, rounds: number): string {
  const fromEnd = rounds - round;
  return fromEnd === 0 ? "Final" : fromEnd === 1 ? "Semifinal" : fromEnd === 2 ? "Quarterfinal" : `Round ${round}`;
}

/** How a pickup was there to be had: "Free agent" or "Won for $5 · you had $60". */
export function pickupSource(pickup: Pick<ReviewPickup, "kind" | "bid" | "budgetLeft" | "priority">): string {
  if (pickup.kind === "free-agent") return "Free agent";
  if (pickup.priority === "rolling") return "Rolling priority";
  if (pickup.priority === "reverse_standings") return "Reverse standings";
  if (pickup.bid === null) return "Waiver claim";
  return pickup.budgetLeft === null ? `Won for $${pickup.bid}` : `Won for $${pickup.bid} · you had $${pickup.budgetLeft}`;
}

/** A median league's second game of the week: "Median W", or "Median L · Fixable" with its cause. */
export function medianLabel(result: "W" | "L" | "T", cause: keyof typeof CAUSE_LABELS | null): string {
  return cause ? `Median ${result} · ${CAUSE_LABELS[cause]}` : `Median ${result}`;
}

/** "Weeks 3 and 9" / "Week 3" for the weeks that could not be loaded. */
export function missingWeeksLabel(weeks: readonly number[]): string {
  if (weeks.length === 1) return `Week ${weeks[0]}`;
  return `Weeks ${weeks.slice(0, -1).join(", ")} and ${weeks[weeks.length - 1]}`;
}
