import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import type {
  Dashboard,
  League,
  MatchupSelection,
  PlayerLink,
} from "../dashboard-types";
import { comparisonSeed } from "../lib/comparison-seed";
import type { RankingHorizon, RankingPosition } from "../dashboard-url";

/** Modes that share the Players primary page (excludes draft — that is ?tab=draft). */
export type ExplorerMode = "rankings" | "waivers" | "comparison";

export function isExplorerMode(tab: string): tab is ExplorerMode {
  return (
    tab === "rankings"
    || tab === "waivers"
    || tab === "comparison"
  );
}

const LazyPlayerPool = lazy(() => import("./player-pool").then((module) => ({ default: module.PlayerPool })));
const LazyComparisonTool = lazy(() => import("./comparison").then((module) => ({ default: module.ComparisonTool })));

function ExplorerFallback({ label }: { label: string }) {
  return (
    <section className="section-loading" role="status" aria-live="polite" aria-busy="true" aria-label={label}>
      <span>{label}</span>
    </section>
  );
}

/** Mounted within Suspense so the restored offset can reach the actual list. */
function RestorePlayersScroll({ positions, viewKey }: { positions: Map<string, number>; viewKey: string }) {
  useLayoutEffect(() => {
    const top = positions.get(viewKey);
    if (top !== undefined) window.scrollTo({ top, behavior: "instant" });
    return () => { positions.set(viewKey, window.scrollY); };
  }, [positions, viewKey]);
  return null;
}

export function Explorer({
  mode,
  scrollPositions,
  rowCounts,
  dashboard,
  league,
  onOpenMatchup,
  onOpenLeagueTeam,
  rankingPosition,
  rankingHorizon,
  rankingQuery,
  onRankingFiltersChange,
  onOpenPlayer,
  linkedPlayerId,
  onOpenLinkedPlayer,
  comparePlayerId,
  compareSecondPlayerId,
  onComparePlayersChange,
  onAsk,
}: {
  mode: ExplorerMode;
  scrollPositions: Map<string, number>;
  rowCounts: Map<string, number>;
  dashboard: Dashboard;
  league: League;
  onOpenMatchup?: (matchup: MatchupSelection) => void;
  onOpenLeagueTeam?: (rosterId: number) => void;
  rankingPosition: RankingPosition | null;
  rankingHorizon: RankingHorizon | null;
  rankingQuery: string | null;
  onRankingFiltersChange: (filters: {
    position: RankingPosition | null;
    horizon: RankingHorizon | null;
    query: string | null;
  }) => void;
  onOpenPlayer: (playerId: string) => void;
  /** Dashboard player to seed the first Comparison slot with (the `c1` URL parameter). */
  comparePlayerId?: string | null;
  /** Second Comparison slot (the `c2` URL parameter). */
  compareSecondPlayerId?: string | null;
  /** The user changed a Comparison slot: the two picks' dashboard player ids, for `c1` and `c2`. */
  onComparePlayersChange?: (first: string | null, second: string | null) => void;
  /** Hands a question to the Ask sheet (an Assistant card's follow-up). */
  onAsk?: (question: string) => void;
} & PlayerLink): ReactNode {
  const viewKey = `${mode}:${league.id}`;
  switch (mode) {
    case "rankings":
    case "waivers":
      return (
        <Suspense fallback={<ExplorerFallback label="Loading players…" />}>
          <LazyPlayerPool
            dashboard={dashboard}
            league={league}
            availableOnly={mode === "waivers"}
            rowCounts={rowCounts}
            onOpenMatchup={onOpenMatchup}
            onOpenLeagueTeam={onOpenLeagueTeam}
            rankingPosition={rankingPosition}
            rankingHorizon={rankingHorizon}
            rankingQuery={rankingQuery}
            onRankingFiltersChange={onRankingFiltersChange}
            linkedPlayerId={linkedPlayerId}
            onOpenLinkedPlayer={onOpenLinkedPlayer}
            onAsk={onAsk}
          />
          <RestorePlayersScroll positions={scrollPositions} viewKey={viewKey} />
        </Suspense>
      );
    case "comparison":
      return (
        <Suspense fallback={<ExplorerFallback label="Loading comparison…" />}>
          <SeededComparison
            dashboard={dashboard}
            league={league}
            comparePlayerId={comparePlayerId ?? null}
            compareSecondPlayerId={compareSecondPlayerId ?? null}
            onComparePlayersChange={onComparePlayersChange}
            onOpenPlayer={onOpenPlayer}
            onOpenMatchup={onOpenMatchup}
            onAsk={onAsk}
          />
          <RestorePlayersScroll positions={scrollPositions} viewKey={viewKey} />
        </Suspense>
      );
    default: {
      const unreachable: never = mode;
      return unreachable;
    }
  }
}

/**
 * Comparison seeded from the URL. The tool applies a seed once per key, so the key
 * advances each time the requested player changes and a repeated link re-seeds.
 */
function SeededComparison({ dashboard, league, comparePlayerId, compareSecondPlayerId, onComparePlayersChange, onOpenPlayer, onOpenMatchup, onAsk }: {
  dashboard: Dashboard;
  league: League;
  comparePlayerId: string | null;
  compareSecondPlayerId: string | null;
  onComparePlayersChange?: (first: string | null, second: string | null) => void;
  onOpenPlayer: (playerId: string) => void;
  onOpenMatchup?: (matchup: MatchupSelection) => void;
  onAsk?: (question: string) => void;
}) {
  const seedId = `${comparePlayerId ?? ""}|${compareSecondPlayerId ?? ""}`;
  const seed = useRef<{ id: string | null; key: number }>({ id: null, key: 0 });
  // The pair the tool itself last wrote to the URL. That change comes back here as new ids, and must
  // not re-seed the tool: the picks are already on screen, and a re-seed could drop one it can't match.
  const published = useRef<string | null>(null);
  if (seed.current.id !== seedId) {
    const isOwnEcho = published.current === seedId;
    seed.current = { id: seedId, key: isOwnEcho ? seed.current.key : seed.current.key + 1 };
    // The marker covers that one round trip only. Kept longer, Back or Forward to the same pair would be mistaken for the echo and not re-seed.
    if (isOwnEcho) published.current = null;
  }
  const publishPlayers = useCallback((first: string | null, second: string | null) => {
    const next = `${first ?? ""}|${second ?? ""}`;
    // A publish that doesn't change the URL has no echo to wait for.
    published.current = next === seed.current.id ? null : next;
    onComparePlayersChange?.(first, second);
  }, [onComparePlayersChange]);
  const selection = useCallback(
    (playerId: string | null) => comparisonSeed(dashboard, league.seasonLongFormat.key, playerId),
    [dashboard, league.seasonLongFormat.key],
  );
  // A link with only the second slot filled (the first was cleared) still opens with that player, in the first slot.
  const initialPlayer = useMemo(() => selection(comparePlayerId ?? compareSecondPlayerId), [comparePlayerId, compareSecondPlayerId, selection]);
  const initialSecondPlayer = useMemo(() => (comparePlayerId ? selection(compareSecondPlayerId) : null), [comparePlayerId, compareSecondPlayerId, selection]);
  return (
    <LazyComparisonTool
      dashboard={dashboard}
      league={league}
      initialPlayer={initialPlayer}
      initialSecondPlayer={initialSecondPlayer}
      initialKey={seed.current.key}
      onPlayersChange={publishPlayers}
      onOpenPlayer={onOpenPlayer}
      onOpenMatchup={onOpenMatchup}
      onAsk={onAsk}
    />
  );
}
