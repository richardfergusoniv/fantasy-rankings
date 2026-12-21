import type { Dashboard } from "./dashboard-types";

// The full dashboard (browser cache or a manual refresh) can carry an
// empty analytics section for the same snapshot the streamed sections
// project from, and it wins the freshness tie in App's candidate pick.
// When the winner's analytics is empty and the streamed section has
// entities, take the streamed analytics; every other section stays
// with the winner. Snapshots must match: a newer full dashboard must
// never pick up an older snapshot's analytics.
export function withStreamedAnalytics(dashboard: Dashboard | undefined, streamed: Dashboard | undefined): Dashboard | undefined {
  if (!dashboard || !streamed) return dashboard;
  if (dashboard.analytics.entities.length > 0 || streamed.analytics.entities.length === 0) return dashboard;
  if (dashboard.asOf !== streamed.asOf) return dashboard;
  return { ...dashboard, analytics: streamed.analytics };
}

// Same tie, for the trade section: a dashboard cached from a tab that never
// loaded it (Draft, Comparison) carries empty tradeTeams for every league.
// When the streamed dashboard of the same snapshot has them, take the
// streamed trade fields league by league; everything else stays with the
// winner.
export function withStreamedTrade(dashboard: Dashboard | undefined, streamed: Dashboard | undefined): Dashboard | undefined {
  if (!dashboard || !streamed || dashboard === streamed) return dashboard;
  if (dashboard.asOf !== streamed.asOf) return dashboard;
  const streamedById = new Map(streamed.leagues.map((league) => [league.id, league]));
  let changed = false;
  const leagues = dashboard.leagues.map((league) => {
    const source = streamedById.get(league.id);
    if (league.tradeTeams.length > 0 || !source || source.tradeTeams.length === 0) return league;
    changed = true;
    return { ...league, tradeTeams: source.tradeTeams, tradeStarterSlots: source.tradeStarterSlots };
  });
  return changed ? { ...dashboard, leagues } : dashboard;
}
