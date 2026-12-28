import { describe, expect, it } from "vitest";
import {
  COMMAND_PAGES,
  COMMAND_RESULT_LIMIT,
  EXTRA_COMMAND_PAGES,
  PRIMARY_COMMAND_PAGES,
  commandOptionId,
  filterCommandItems,
  type CommandLeagueItem,
  type CommandPlayerItem,
} from "./command-palette";

const leagues: CommandLeagueItem[] = [
  { kind: "league", id: "l1", label: "Ladz XII" },
  { kind: "league", id: "l2", label: "C2C Superconference" },
];

const players: CommandPlayerItem[] = [
  { kind: "player", id: "p1", label: "Christian McCaffrey", position: "RB" },
  { kind: "player", id: "p2", label: "Justin Jefferson", position: "WR" },
  { kind: "player", id: "p3", label: "Josh Allen", position: "QB" },
  { kind: "player", id: "p4", label: "Travis Kelce", position: "TE" },
  { kind: "player", id: "p5", label: "Tyreek Hill", position: "WR" },
  { kind: "player", id: "p6", label: "Saquon Barkley", position: "RB" },
  { kind: "player", id: "p7", label: "CeeDee Lamb", position: "WR" },
  { kind: "player", id: "p8", label: "Patrick Mahomes", position: "QB" },
  { kind: "player", id: "p9", label: "Ja'Marr Chase", position: "WR" },
];

describe("filterCommandItems", () => {
  it("returns primary pages when the query is empty", () => {
    const results = filterCommandItems("", { pages: COMMAND_PAGES, leagues, players });
    expect(results).toHaveLength(PRIMARY_COMMAND_PAGES.length);
    expect(results.every((item) => item.kind === "page")).toBe(true);
    expect(results.map((item) => item.label)).toEqual([
      "All leagues",
      "Matchup",
      "Players",
      "League",
      "Tools",
    ]);
  });

  it("finds Draft, Trade History, and Analytics from the palette", () => {
    expect(filterCommandItems("draft", { pages: COMMAND_PAGES, leagues, players })).toEqual([
      expect.objectContaining({ kind: "page", label: "Draft", tab: "draft" }),
    ]);
    expect(filterCommandItems("history", { pages: COMMAND_PAGES, leagues, players })).toEqual([
      expect.objectContaining({ kind: "page", label: "Trade History", tab: "trade", tradeMode: "history" }),
    ]);
    expect(filterCommandItems("analytics", { pages: COMMAND_PAGES, leagues, players })).toEqual([
      expect.objectContaining({ kind: "page", label: "Analytics", tab: "analytics" }),
    ]);
  });

  it("matches pages by label", () => {
    const results = filterCommandItems("match", { pages: PRIMARY_COMMAND_PAGES, leagues, players });
    expect(results).toEqual([
      expect.objectContaining({ kind: "page", label: "Matchup", tab: "team" }),
    ]);
  });

  it("matches players by name and caps at 8", () => {
    const results = filterCommandItems("a", { pages: PRIMARY_COMMAND_PAGES, leagues, players });
    expect(results.length).toBeLessThanOrEqual(COMMAND_RESULT_LIMIT);
    expect(results.length).toBe(COMMAND_RESULT_LIMIT);
    const playerHits = results.filter((item) => item.kind === "player");
    expect(playerHits.length).toBeGreaterThan(0);
    expect(playerHits.every((item) => item.kind === "player" && item.label.toLowerCase().includes("a"))).toBe(true);
  });

  it("matches a specific player name", () => {
    const results = filterCommandItems("jefferson", { pages: PRIMARY_COMMAND_PAGES, leagues, players });
    expect(results).toEqual([
      expect.objectContaining({ kind: "player", id: "p2", label: "Justin Jefferson" }),
    ]);
  });

  it("opens the All leagues home from its own entry, not the Game lines tab", () => {
    const home = PRIMARY_COMMAND_PAGES.find((page) => page.id === "all-leagues");
    expect(home).toEqual({ kind: "page", id: "all-leagues", label: "All leagues", tab: null });
    expect(COMMAND_PAGES.some((page) => page.label === "Monitor")).toBe(false);
    expect(PRIMARY_COMMAND_PAGES.map((page) => page.id)).toEqual([
      "all-leagues",
      "team",
      "players",
      "league",
      "tools",
    ]);
  });

  it("reaches every sub-view by its tab name", () => {
    const find = (query: string) => filterCommandItems(query, { pages: COMMAND_PAGES, leagues: [], players: [] });
    expect(find("waivers")).toEqual([expect.objectContaining({ label: "Waivers", tab: "waivers" })]);
    expect(find("projected")).toEqual([expect.objectContaining({ label: "Projected", tab: "outcomes" })]);
    expect(find("season review")).toEqual([expect.objectContaining({ label: "Season review", tab: "outcomes", projectedView: "review" })]);
    expect(find("hindsight")).toEqual([expect.objectContaining({ label: "Hindsight", tab: "outcomes", projectedView: "hindsight" })]);
    expect(find("game lines")).toEqual([expect.objectContaining({ label: "Game lines", tab: "monitor" })]);
    expect(find("team stats")).toEqual([expect.objectContaining({ label: "Team stats", tab: "team-stats" })]);
    expect(find("comparison")).toEqual([expect.objectContaining({ label: "Comparison", tab: "comparison" })]);
    // "trade" lists the calculator before its History mode.
    expect(find("trade").map((item) => item.label)).toEqual(["Trade", "Trade History"]);
    expect(find("trade")[0]).not.toHaveProperty("tradeMode");
  });

  it("gives every page a unique id and label", () => {
    expect(new Set(COMMAND_PAGES.map((page) => page.id)).size).toBe(COMMAND_PAGES.length);
    expect(new Set(COMMAND_PAGES.map((page) => page.label)).size).toBe(COMMAND_PAGES.length);
    expect(EXTRA_COMMAND_PAGES.every((page) => page.tab !== null)).toBe(true);
  });
});

describe("commandOptionId", () => {
  it("builds a DOM-safe id that differs by kind", () => {
    expect(commandOptionId({ kind: "player", id: "4046", label: "Patrick Mahomes", position: "QB" })).toBe("command-option-player-4046");
    expect(commandOptionId({ kind: "league", id: "4046", label: "Ladz XII" })).toBe("command-option-league-4046");
    expect(commandOptionId({ kind: "player", id: "KC DEF/1", label: "Chiefs", position: "DEF" })).toBe("command-option-player-KC_DEF_1");
  });
});
