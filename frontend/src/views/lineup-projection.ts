/** True when Optimized starters differ from the current lineup at any slot. */
export function isOptimizedLineupChanged(
  optimizedStarterIds: Array<string | null | undefined>,
  currentStarterIds: Array<string | null | undefined>,
): boolean {
  const length = Math.max(optimizedStarterIds.length, currentStarterIds.length);
  for (let index = 0; index < length; index += 1) {
    if ((optimizedStarterIds[index] ?? null) !== (currentStarterIds[index] ?? null)) {
      return true;
    }
  }
  return false;
}

/** Per-player score button classes — no amber highlight on row projections. */
export function matchupProjectionClassName(options: {
  scoreLabel: "PROJ" | "PTS";
}): string {
  const parts = ["matchup-number", "matchup-player-score"];
  if (options.scoreLabel === "PTS") parts.push("actual");
  return parts.join(" ");
}

/** Matchup card total projection — amber only when Optimized and lineup isn't already set. */
export function optimizedTotalProjectionClassName(options: {
  optimizedMode: boolean;
  lineupChanged: boolean;
}): string | undefined {
  if (options.optimizedMode && options.lineupChanged) return "is-optimized-total";
  return undefined;
}

/**
 * Matchup phase badge from the starters' game phases: "Live" once any
 * non-bye starter's game is live, "Final" only when every non-bye starter
 * is final. Bye and empty slots do not block Final; an unknown phase does.
 */
export function matchupPhaseBadge(
  starters: readonly { playerId?: string; isBye?: boolean; gamePhase?: "pregame" | "live" | "final" | null }[],
): "Live" | "Final" | null {
  const active = starters.filter((starter) => !starter.isBye && starter.playerId !== "0");
  if (active.some((starter) => starter.gamePhase === "live")) return "Live";
  if (active.length > 0 && active.every((starter) => starter.gamePhase === "final")) return "Final";
  return null;
}
