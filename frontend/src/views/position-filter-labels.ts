import type { BasePosition, PositionFilter } from "../dashboard-types";

/** Visible label for Rankings/Waivers position tabs (ROOK matches QB/RB casing). */
export function positionFilterTabLabel(item: PositionFilter): string {
  if (item === "DEF") return "DST";
  if (item === "ROOKIES") return "ROOK";
  return item;
}

/** Accessible name when the visible label is abbreviated. */
export function positionFilterTabAriaLabel(item: PositionFilter): string | undefined {
  return item === "ROOKIES" ? "Rookies" : undefined;
}

export type RankingPositionOption = {
  value: PositionFilter;
  label: string;
  ariaLabel?: string;
  disabled: boolean;
};

/**
 * Position chips for the rankings and waivers row, plus the positions that
 * can actually be selected at this horizon. K and DST stay in the row in
 * season long, disabled, because season values do not cover them. While
 * searching, every chip stays and is disabled, because search covers all
 * positions. Search disabling never changes the selectable set, so the
 * selected position survives typing and clearing a query.
 */
export function rankingPositionFilter({
  basePositions,
  seasonLong,
  dynasty,
  showSuper,
  searching,
}: {
  basePositions: readonly BasePosition[];
  seasonLong: boolean;
  dynasty: boolean;
  showSuper: boolean;
  searching: boolean;
}): { options: RankingPositionOption[]; selectablePositions: PositionFilter[] } {
  const modifiers: PositionFilter[] = [
    ...(seasonLong ? ["ALL" as const] : []),
    "FLEX",
    ...(showSuper ? ["SUPER" as const] : []),
    ...(dynasty ? ["ROOKIES" as const] : []),
  ];
  const selectablePositions: PositionFilter[] = [
    ...basePositions.filter((item) => !seasonLong || (item !== "K" && item !== "DEF")),
    ...modifiers,
  ];
  const options = [...basePositions, ...modifiers].map((item) => {
    const seasonLongUnavailable = seasonLong && (item === "K" || item === "DEF");
    const disabled = searching || seasonLongUnavailable;
    const label = positionFilterTabLabel(item);
    const ariaLabel = searching
      ? `${positionFilterTabAriaLabel(item) ?? label}, unavailable while searching all positions`
      : seasonLongUnavailable
        ? `${label}, not available in season long rankings`
        : positionFilterTabAriaLabel(item);
    return { value: item, label, ariaLabel, disabled };
  });
  return { options, selectablePositions };
}

/** Selected position clamped to the selectable set, never a disabled chip. */
export function effectiveRankingPosition(position: PositionFilter, selectablePositions: readonly PositionFilter[]): PositionFilter {
  return selectablePositions.includes(position) ? position : (selectablePositions[0] ?? "QB");
}
