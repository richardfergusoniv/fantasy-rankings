import type { Tab } from "../dashboard-types";
import type { ProjectedView, TradeMode } from "../dashboard-url";

export type CommandPageItem = {
  kind: "page";
  id: string;
  label: string;
  /** The tab this opens. `null` is the All leagues home, which is not a tab. */
  tab: Tab | null;
  /** Optional trade analyzer mode when opening League → Trade. */
  tradeMode?: TradeMode;
  projectedView?: ProjectedView;
};

export type CommandLeagueItem = {
  kind: "league";
  id: string;
  label: string;
};

export type CommandPlayerItem = {
  kind: "player";
  id: string;
  label: string;
  position: string;
};

export type CommandItem = CommandPageItem | CommandLeagueItem | CommandPlayerItem;

export const COMMAND_RESULT_LIMIT = 8;

/**
 * The home screen and the primary nav pages, each opening its default tab.
 * Labels match what the screen calls itself: the header button says
 * "All leagues", and the "monitor" tab id is the Game lines view.
 */
export const PRIMARY_COMMAND_PAGES: CommandPageItem[] = [
  { kind: "page", id: "all-leagues", label: "All leagues", tab: null },
  { kind: "page", id: "team", label: "Matchup", tab: "team" },
  { kind: "page", id: "players", label: "Players", tab: "rankings" },
  { kind: "page", id: "league", label: "League", tab: "power" },
  { kind: "page", id: "tools", label: "Tools", tab: "monitor" },
];

/** Every other view, found by typing its name (the sub-tabs under each primary page). */
export const EXTRA_COMMAND_PAGES: CommandPageItem[] = [
  { kind: "page", id: "waivers", label: "Waivers", tab: "waivers" },
  { kind: "page", id: "comparison", label: "Comparison", tab: "comparison" },
  { kind: "page", id: "projected", label: "Projected", tab: "outcomes" },
  { kind: "page", id: "season-review", label: "Season review", tab: "outcomes", projectedView: "review" },
  { kind: "page", id: "what-if", label: "What-if season", tab: "outcomes", projectedView: "whatif" },
  { kind: "page", id: "trade", label: "Trade", tab: "trade" },
  { kind: "page", id: "trade-history", label: "Trade History", tab: "trade", tradeMode: "history" },
  { kind: "page", id: "draft", label: "Draft", tab: "draft" },
  { kind: "page", id: "game-lines", label: "Game lines", tab: "monitor" },
  { kind: "page", id: "team-stats", label: "Team stats", tab: "team-stats" },
  { kind: "page", id: "charts", label: "Analytics", tab: "analytics" },
];

export const COMMAND_PAGES: CommandPageItem[] = [...PRIMARY_COMMAND_PAGES, ...EXTRA_COMMAND_PAGES];

/** DOM id of one result row, for the search box's `aria-activedescendant`. */
export function commandOptionId(item: CommandItem): string {
  return `command-option-${item.kind}-${item.id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("[contenteditable='true']"));
}

function labelMatches(needle: string, label: string): boolean {
  if (!needle) return true;
  return label.toLowerCase().includes(needle);
}

/**
 * Filter palette sources by query. Pages, then leagues, then players.
 * Caps at {@link COMMAND_RESULT_LIMIT}. Empty query returns the primary pages only.
 */
export function filterCommandItems(
  query: string,
  sources: {
    pages: CommandPageItem[];
    leagues: CommandLeagueItem[];
    players: CommandPlayerItem[];
  },
): CommandItem[] {
  const needle = query.trim().toLowerCase();
  const results: CommandItem[] = [];
  const pages = needle ? sources.pages : sources.pages.filter((page) => PRIMARY_COMMAND_PAGES.some((primary) => primary.id === page.id));

  for (const page of pages) {
    if (!labelMatches(needle, page.label)) continue;
    results.push(page);
    if (results.length >= COMMAND_RESULT_LIMIT) return results;
  }

  if (!needle) return results;

  for (const league of sources.leagues) {
    if (!labelMatches(needle, league.label)) continue;
    results.push(league);
    if (results.length >= COMMAND_RESULT_LIMIT) return results;
  }

  for (const player of sources.players) {
    if (!labelMatches(needle, player.label) && !labelMatches(needle, player.position)) continue;
    results.push(player);
    if (results.length >= COMMAND_RESULT_LIMIT) return results;
  }

  return results;
}
