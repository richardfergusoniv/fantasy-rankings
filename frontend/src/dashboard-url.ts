import type { MatchupSelection } from "./dashboard-types";

export const DASHBOARD_TABS = [
  "team",
  "rankings",
  "waivers",
  "comparison",
  "power",
  "outcomes",
  "draft",
  "trade",
  "monitor",
  "team-stats",
  "analytics",
] as const;

/** Former Explorer Tables datasets — ignored when present on legacy URLs. */
export const LEGACY_TABLES_DATASETS = ["sos", "offense", "defense", "offensive-line", "team-overall"] as const;

export type DashboardTab = (typeof DASHBOARD_TABS)[number];

export const RANKING_POSITIONS = ["QB", "RB", "WR", "TE", "K", "DEF", "ALL", "FLEX", "SUPER", "ROOKIES"] as const;
export type RankingPosition = (typeof RANKING_POSITIONS)[number];

export const RANKING_HORIZONS = ["week", "ros", "dynasty"] as const;
export type RankingHorizon = (typeof RANKING_HORIZONS)[number];

export const DRAFT_POSITIONS = ["ALL", "QB", "RB", "WR", "TE", "K", "DEF", "ROOKIES"] as const;
export type DraftPosition = (typeof DRAFT_POSITIONS)[number];

export const DRAFT_ROOMS = ["board", "myTeam", "altPicks"] as const;
export type DraftRoom = (typeof DRAFT_ROOMS)[number];

export const CHART_DATASETS = ["advanced", "projections"] as const;
export type ChartDataset = (typeof CHART_DATASETS)[number];

/** Trade analyzer modes under ?tab=trade (League-adjusted / Market / History). */
export const TRADE_MODES = ["league", "market", "history"] as const;
export type TradeMode = (typeof TRADE_MODES)[number];

/** Views under ?tab=outcomes (League → Projected): the playoff picture, the season review, and the season in hindsight. */
export const PROJECTED_VIEWS = ["playoffs", "review", "hindsight"] as const;
export type ProjectedView = (typeof PROJECTED_VIEWS)[number];
export const DEFAULT_PROJECTED_VIEW: ProjectedView = "playoffs";

export type DashboardUrlState = {
  tab: DashboardTab;
  /**
   * True when the address names its screen with `tab`, even the default Matchup.
   * A plain address opens on Monitor, so the app sets this once Monitor is left:
   * reloading or sharing Matchup then reopens Matchup (see opensOnMonitor).
   * Only read on the default tab; every other tab is always named.
   */
  tabNamed: boolean;
  league: string | null;
  position: RankingPosition | null;
  horizon: RankingHorizon | null;
  query: string | null;
  draftPosition: DraftPosition | null;
  draftQuery: string | null;
  draftRoom: DraftRoom | null;
  chartDataset: ChartDataset | null;
  tradeMode: TradeMode | null;
  playerId: string | null;
  /** Open matchup dialog; travels in `mu` so Back from a tool brings it back. */
  matchup: MatchupSelection | null;
  /** Tool selections. Only serialized on their own tab (see serializeDashboardSearch). */
  teamStatsTeam: string | null;
  teamStatsGroup: string | null;
  teamStatsStat: string | null;
  gameLinesTeam: string | null;
  /** Trade partner's roster id. */
  tradePartner: string | null;
  /** Comparison's first player (dashboard player id). */
  comparePlayerId: string | null;
  /** Comparison's second player, e.g. the opponent's starter from a Matchup Advantage row. */
  compareSecondPlayerId: string | null;
  /** Player to focus in the Analytics scatter (dashboard player id). */
  analyticsPlayerId: string | null;
  /** Projected's view when it is not the default playoff picture. */
  projectedView: ProjectedView | null;
  /** Roster id the season review is run for; null is the viewer's own team. */
  projectedTeam: string | null;
};

/** Reset for every tool selection and the matchup dialog; spread into a commit when leaving a tab. */
export const CLEARED_TOOL_SELECTIONS = {
  matchup: null,
  teamStatsTeam: null,
  teamStatsGroup: null,
  teamStatsStat: null,
  gameLinesTeam: null,
  tradePartner: null,
  comparePlayerId: null,
  compareSecondPlayerId: null,
  analyticsPlayerId: null,
  projectedView: null,
  projectedTeam: null,
} as const satisfies Partial<DashboardUrlState>;

export const DEFAULT_DASHBOARD_TAB: DashboardTab = "team";
export const DEFAULT_TRADE_MODE: TradeMode = "league";

export function emptyDashboardUrlState(): DashboardUrlState {
  return {
    tab: DEFAULT_DASHBOARD_TAB,
    tabNamed: false,
    league: null,
    position: null,
    horizon: null,
    query: null,
    draftPosition: null,
    draftQuery: null,
    draftRoom: null,
    chartDataset: null,
    tradeMode: null,
    playerId: null,
    ...CLEARED_TOOL_SELECTIONS,
  };
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  if (!value) return null;
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

const MATCHUP_TEAM = /^[A-Z]{2,4}$/;
const MATCHUP_PHASES = ["pregame", "live", "final"] as const;

/** `TEAM.OPP.side.phase`, e.g. `CAR.TB.vs.final`; `-` stands for unknown. */
function serializeMatchupParam(matchup: MatchupSelection): string {
  const side = matchup.isAway === null ? "-" : matchup.isAway ? "at" : "vs";
  return `${matchup.team}.${matchup.opponent}.${side}.${matchup.gamePhase ?? "-"}`;
}

function parseMatchupParam(value: string | null): MatchupSelection | null {
  const parts = value?.trim().split(".") ?? [];
  if (parts.length !== 4) return null;
  const [team, opponent, side, phase] = parts as [string, string, string, string];
  if (!MATCHUP_TEAM.test(team) || !MATCHUP_TEAM.test(opponent) || team === opponent) return null;
  if (side !== "-" && side !== "vs" && side !== "at") return null;
  if (phase !== "-" && !(MATCHUP_PHASES as readonly string[]).includes(phase)) return null;
  return {
    team,
    opponent,
    isAway: side === "-" ? null : side === "at",
    gamePhase: phase === "-" ? null : (phase as (typeof MATCHUP_PHASES)[number]),
  };
}

function textParam(value: string | null): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolve dashboard tab from ?tab=, including legacy aliases:
 * - tab=analyze → trade (old Analyze segment)
 * - tab=history → trade + history mode (old History segment)
 * - tab=strengthOfSchedule | tab=tables → rankings (Explorer Tables removed)
 * - tab=charts → analytics (Players Charts removed; chart builder lives in Tools)
 */
export function resolveDashboardTab(rawTab: string | null): {
  tab: DashboardTab;
  legacyTradeMode: TradeMode | null;
} {
  const direct = oneOf(rawTab, DASHBOARD_TABS);
  if (direct) return { tab: direct, legacyTradeMode: null };
  if (rawTab === "analyze") return { tab: "trade", legacyTradeMode: "league" };
  if (rawTab === "history") return { tab: "trade", legacyTradeMode: "history" };
  if (rawTab === "strengthOfSchedule" || rawTab === "tables") {
    return { tab: "rankings", legacyTradeMode: null };
  }
  if (rawTab === "charts") return { tab: "analytics", legacyTradeMode: null };
  // Pricing was retired; its player's value now lives on the player card.
  if (rawTab === "pricing") return { tab: "rankings", legacyTradeMode: null };
  return { tab: DEFAULT_DASHBOARD_TAB, legacyTradeMode: null };
}

/**
 * Resolve trade analyzer mode from ?tmode= plus legacy ?view= / ?tradeView=.
 * Defaults to league when absent (serialized as omitted).
 */
export function resolveTradeMode(
  params: URLSearchParams,
  legacyTradeMode: TradeMode | null,
): TradeMode | null {
  const fromTmode = oneOf(params.get("tmode"), TRADE_MODES);
  if (fromTmode) return fromTmode === DEFAULT_TRADE_MODE ? null : fromTmode;

  const legacyView = params.get("view") ?? params.get("tradeView");
  if (legacyView === "history") return "history";
  if (legacyView === "analyze" || legacyView === "league") return null;
  if (legacyView === "market") return "market";

  if (legacyTradeMode && legacyTradeMode !== DEFAULT_TRADE_MODE) return legacyTradeMode;
  return null;
}

/**
 * Whether the app opens on Monitor for this link. A link that names a screen
 * (`tab`, even `tab=team`), a player or a matchup goes where it points; only
 * a link with none of those (the plain app address, or just a league) lands on Monitor.
 */
export function opensOnMonitor(search: string): boolean {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  return !params.has("tab") && !params.has("player") && !params.has("mu");
}

/**
 * Whether the app starts on Monitor once the leagues are known. Monitor is
 * every league at a glance, so with exactly one league it is skipped and the
 * app opens on that league's Matchup. `leagueCount` is undefined until the
 * dashboard has loaded.
 */
export function startsOnMonitor(search: string, leagueCount: number | undefined): boolean {
  return opensOnMonitor(search) && leagueCount !== 1;
}

export function parseDashboardSearch(search: string): DashboardUrlState {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const rawTab = params.get("tab");
  const { tab, legacyTradeMode } = resolveDashboardTab(rawTab);
  // Legacy Tables tool used ?table=sos|offense|… (local UI state that sometimes
  // leaked into shared links). Drop those params by routing to Rankings — but not
  // when the URL explicitly named Charts (now Monitor).
  const legacyTable = params.get("table") ?? params.get("dataset");
  const redirectedFromTablesDataset = Boolean(
    legacyTable && (LEGACY_TABLES_DATASETS as readonly string[]).includes(legacyTable),
  );
  const forceRankingsFromTables =
    redirectedFromTablesDataset
    && tab === DEFAULT_DASHBOARD_TAB
    && rawTab !== "charts";
  return {
    tab: forceRankingsFromTables ? "rankings" : tab,
    tabNamed: rawTab === DEFAULT_DASHBOARD_TAB,
    league: textParam(params.get("league")),
    position: oneOf(params.get("pos"), RANKING_POSITIONS),
    horizon: oneOf(params.get("horizon"), RANKING_HORIZONS),
    query: textParam(params.get("q")),
    draftPosition: oneOf(params.get("dpos"), DRAFT_POSITIONS),
    draftQuery: textParam(params.get("dq")),
    draftRoom: oneOf(params.get("room"), DRAFT_ROOMS),
    chartDataset: oneOf(params.get("chart"), CHART_DATASETS),
    tradeMode: resolveTradeMode(params, legacyTradeMode),
    playerId: textParam(params.get("player")) ?? (rawTab === "pricing" ? textParam(params.get("pp")) : null),
    matchup: parseMatchupParam(params.get("mu")),
    teamStatsTeam: textParam(params.get("ts")),
    teamStatsGroup: textParam(params.get("tg")),
    teamStatsStat: textParam(params.get("tst")),
    gameLinesTeam: textParam(params.get("gt")),
    tradePartner: textParam(params.get("tp")),
    comparePlayerId: textParam(params.get("c1")),
    compareSecondPlayerId: textParam(params.get("c2")),
    analyticsPlayerId: textParam(params.get("ap")),
    projectedView: tab === "outcomes" ? nonDefaultProjectedView(params.get("pv")) : null,
    projectedTeam: tab === "outcomes" ? textParam(params.get("pt")) : null,
  };
}

function nonDefaultProjectedView(value: string | null): ProjectedView | null {
  const view = oneOf(value, PROJECTED_VIEWS);
  return view === DEFAULT_PROJECTED_VIEW ? null : view;
}

export function effectiveProjectedView(state: Pick<DashboardUrlState, "projectedView">): ProjectedView {
  return state.projectedView ?? DEFAULT_PROJECTED_VIEW;
}

export function serializeDashboardSearch(state: DashboardUrlState): string {
  const params = new URLSearchParams();
  // Matchup is the default tab, but a plain address opens on Monitor: name it once Monitor has been left.
  if (state.tab !== DEFAULT_DASHBOARD_TAB || state.tabNamed) params.set("tab", state.tab);
  if (state.league) params.set("league", state.league);
  // Filter parameters only travel with their owning tab, like the tool
  // selections below. The state itself is kept, so returning to the owning
  // tab restores its filters; other tabs' links never carry them.
  // Rankings and Waivers share the player pool, so they share its filters.
  if (state.tab === "rankings" || state.tab === "waivers") {
    if (state.position) params.set("pos", state.position);
    if (state.horizon) params.set("horizon", state.horizon);
    if (state.query) params.set("q", state.query);
  }
  if (state.tab === "draft") {
    if (state.draftPosition) params.set("dpos", state.draftPosition);
    if (state.draftQuery) params.set("dq", state.draftQuery);
    if (state.draftRoom) params.set("room", state.draftRoom);
  }
  if (state.tab === "analytics" && state.chartDataset) params.set("chart", state.chartDataset);
  if (state.tab === "trade" && state.tradeMode && state.tradeMode !== DEFAULT_TRADE_MODE) params.set("tmode", state.tradeMode);
  if (state.playerId) params.set("player", state.playerId);
  if (state.matchup) params.set("mu", serializeMatchupParam(state.matchup));
  // Tool selections only travel with their own tab, so leaving a tool never
  // leaks its parameters into other tabs' links.
  if (state.tab === "team-stats") {
    if (state.teamStatsTeam) params.set("ts", state.teamStatsTeam);
    if (state.teamStatsGroup) params.set("tg", state.teamStatsGroup);
    if (state.teamStatsStat) params.set("tst", state.teamStatsStat);
  }
  if (state.tab === "monitor" && state.gameLinesTeam) params.set("gt", state.gameLinesTeam);
  if (state.tab === "trade" && state.tradePartner) params.set("tp", state.tradePartner);
  if (state.tab === "comparison" && state.comparePlayerId) params.set("c1", state.comparePlayerId);
  if (state.tab === "comparison" && state.compareSecondPlayerId) params.set("c2", state.compareSecondPlayerId);
  if (state.tab === "analytics" && state.analyticsPlayerId) params.set("ap", state.analyticsPlayerId);
  if (state.tab === "outcomes" && state.projectedView && state.projectedView !== DEFAULT_PROJECTED_VIEW) {
    params.set("pv", state.projectedView);
    // The team picker belongs to the review views; the playoff picture has none.
    if (state.projectedTeam) params.set("pt", state.projectedTeam);
  }
  const value = params.toString();
  return value ? `?${value}` : "";
}

function retainedOneOf<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" ? oneOf(value, allowed) : null;
}

function retainedText(value: unknown): string | null {
  return typeof value === "string" ? textParam(value) : null;
}

/**
 * State for a history entry reached by Back or Forward (or a reload of one).
 * Serialization keeps each filter only on its owning tab, so the entry URL
 * alone has lost the other tabs' filters; writeHistory saved the full state
 * in history.state, and those retained filters are restored from it. The
 * destination tab's own filters come from the URL exactly as written, so a
 * filter cleared on that entry stays cleared instead of being resurrected.
 * Anything malformed in history.state is ignored, like a bad URL parameter.
 */
export function restoreRetainedFilters(parsed: DashboardUrlState, historyState: unknown): DashboardUrlState {
  const retained = (typeof historyState === "object" && historyState !== null
    ? historyState
    : {}) as Record<string, unknown>;
  const poolActive = parsed.tab === "rankings" || parsed.tab === "waivers";
  const retainedTradeMode = retainedOneOf(retained.tradeMode, TRADE_MODES);
  return {
    ...parsed,
    position: poolActive ? parsed.position : retainedOneOf(retained.position, RANKING_POSITIONS),
    horizon: poolActive ? parsed.horizon : retainedOneOf(retained.horizon, RANKING_HORIZONS),
    query: poolActive ? parsed.query : retainedText(retained.query),
    draftPosition: parsed.tab === "draft" ? parsed.draftPosition : retainedOneOf(retained.draftPosition, DRAFT_POSITIONS),
    draftQuery: parsed.tab === "draft" ? parsed.draftQuery : retainedText(retained.draftQuery),
    draftRoom: parsed.tab === "draft" ? parsed.draftRoom : retainedOneOf(retained.draftRoom, DRAFT_ROOMS),
    chartDataset: parsed.tab === "analytics" ? parsed.chartDataset : retainedOneOf(retained.chartDataset, CHART_DATASETS),
    tradeMode: parsed.tab === "trade"
      ? parsed.tradeMode
      : retainedTradeMode === DEFAULT_TRADE_MODE ? null : retainedTradeMode,
  };
}

/**
 * Search string for a link that opens a tool: the current league stays,
 * filters travel only when the destination tab owns them, every other tool's
 * selection and the open player sheet are dropped, and `patch` names the
 * destination tab and its selection.
 */
export function toolLinkSearch(state: DashboardUrlState, patch: Partial<DashboardUrlState>): string {
  return serializeDashboardSearch({ ...state, ...CLEARED_TOOL_SELECTIONS, playerId: null, ...patch });
}

/**
 * Patch for switching tabs: the open player and tool selections close, and
 * moving between Rankings and Waivers clears the player search so a search
 * typed in one subview does not carry into the other. The shared position
 * and horizon filters stay, as do the other tabs' filters in state.
 */
export function dashboardTabSwitchPatch(
  current: DashboardTab,
  next: DashboardTab,
  remembered?: DashboardUrlState,
): Partial<DashboardUrlState> {
  const betweenPlayerPoolSubviews =
    current !== next
    && (current === "rankings" || current === "waivers")
    && (next === "rankings" || next === "waivers");
  return {
    tab: next,
    playerId: null,
    ...CLEARED_TOOL_SELECTIONS,
    ...(betweenPlayerPoolSubviews ? { query: null } : {}),
    ...(remembered && (next === "rankings" || next === "waivers")
      ? { position: remembered.position, horizon: remembered.horizon, query: remembered.query }
      : {}),
    ...(remembered && next === "comparison"
      ? { comparePlayerId: remembered.comparePlayerId, compareSecondPlayerId: remembered.compareSecondPlayerId }
      : {}),
  };
}

/**
 * Waivers tab URL that keeps the current league, position filter, horizon,
 * and open player. The player search is dropped, matching a Rankings to
 * Waivers subview switch.
 */
export function waiversSearchPreservingContext(state: DashboardUrlState): string {
  return serializeDashboardSearch({ ...state, tab: "waivers", query: null });
}

export function dashboardUrlHistoryMode(previous: DashboardUrlState, next: DashboardUrlState): "push" | "replace" | "none" {
  if (serializeDashboardSearch(previous) === serializeDashboardSearch(next)) return "none";
  if (previous.tab !== next.tab || previous.playerId !== next.playerId) return "push";
  // Opening the dialog is a history step, so Back closes it; swapping or clearing it edits in place.
  if (previous.matchup === null && next.matchup !== null) return "push";
  return "replace";
}

export function effectiveTradeMode(state: Pick<DashboardUrlState, "tradeMode">): TradeMode {
  return state.tradeMode ?? DEFAULT_TRADE_MODE;
}
