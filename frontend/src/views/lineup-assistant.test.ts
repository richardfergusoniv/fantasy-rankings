import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { eligibleForSlot, optimizeLineup } from "../../../api/_lib/lineup-optimizer";
import { Lineup, forecastTotal } from "./lineup";
import { lineupAssistantAnswer } from "./lineup-assistant";
import type { Dashboard, League, RosterPlayer } from "../dashboard-types";

const NOW = Date.parse("2026-11-15T15:00:00Z");
const p = (id: string, projection: number, over: Partial<RosterPlayer> = {}): RosterPlayer => ({
  playerId: id, name: id, team: "KC", position: "WR", lineupSlot: "WR", isStarter: true, rank: null, projection, projectionSource: null, actual: null,
  gamePhase: "pregame", gameTime: "2026-11-15T18:00:00Z", gamePeriod: null, gameClockSeconds: null, opponent: "LV", isAway: false, isBye: false, injuryStatus: null,
  defenseComponents: null, projectionComponents: null, ...over,
}) as RosterPlayer;
const league = (starters: RosterPlayer[], bench: RosterPlayer[], opp: RosterPlayer[] | null = [p("x", 20)]) =>
  ({ starters, bench, opponentTeam: opp ? { name: "Rivals", teamActual: null, teamProjection: null, starters: opp, bench: [] } : null }) as unknown as Pick<League, "starters" | "bench" | "opponentTeam">;

describe("lineupAssistantAnswer", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([
    { name: "unavailable WR displaced without a swap", injuryStatus: "Out", q: 21.1, k: 7.6, total: 97.03, gains: [11.1, 2.6] },
    { name: "independent rounding", injuryStatus: null, q: 21.14, k: 7.64, total: 99.41, gains: [11.14, 2.64] },
  ])("reconciles Matchup gains for $name", ({ injuryStatus, q, k, total, gains }) => {
    const starters = [
      p("A", 2.3, { injuryStatus }), p("B", 20, { lineupSlot: "FLEX" }),
      p("C", 10, { position: "QB", lineupSlot: "QB" }), p("D", 5, { position: "K", lineupSlot: "K" }),
      p("E", 0, { position: "RB", lineupSlot: "RB", gamePhase: "final", actual: 48.33 }),
    ];
    const bench = [p("Q", q, { position: "QB", lineupSlot: null, isStarter: false }), p("K", k, { position: "K", lineupSlot: null, isStarter: false })];
    const optimized = optimizeLineup(starters, bench, NOW);
    const answer = lineupAssistantAnswer(league(starters, bench, null), NOW)!;
    const before = forecastTotal(starters, NOW)!;
    const after = forecastTotal(optimized.starters, NOW)!;
    expect([before, after]).toEqual([85.63, total]);
    expect(answer.swaps.map((s) => [s.playerIn.playerId, s.playerOut.playerId])).toEqual([["Q", "C"], ["K", "D"]]);
    expect(answer.gain).toBeCloseTo(after - before, 4);
    expect(answer.swaps.map((s) => s.gain)).toEqual(gains);
    expect(answer.adjustments).toEqual(injuryStatus ? [{ player: starters[0], gain: -2.3 }] : []);
    expect(answer.rounding).toBe(0);
    expect([...answer.swaps, ...answer.adjustments].reduce((sum, change) => sum + change.gain, 0)).toBeCloseTo(answer.gain, 4);

    vi.spyOn(Date, "now").mockReturnValue(NOW);
    const fixture = { ...league(starters, bench, null), teamActual: null, powerRankingsWeek: [], tradeTeams: [] } as unknown as League;
    const html = renderToStaticMarkup(createElement(Lineup, {
      league: fixture, dashboard: { strengthOfSchedule: [] } as unknown as Dashboard,
      onOpenMatchup: vi.fn(), linkedPlayerId: null, onOpenLinkedPlayer: vi.fn(),
    }));
    expect(html.match(/class="matchup-swap"/g)).toHaveLength(2);
    expect(html).toContain(injuryStatus ? "+11.40 pts" : "+13.78 pts");
    expect(html.includes('aria-label="Adjustment"')).toBe(Boolean(injuryStatus));
    if (injuryStatus) expect(html).toContain("<dt>WR: A</dt><dd>-2.30 pts</dd>");
  });

  it("accounts for repeated slots vacated by retained starters without inventing swaps", () => {
    const starters = [
      p("out", 3, { injuryStatus: "Out" }), p("bye", 7, { isBye: true }),
      p("one", 10, { lineupSlot: "FLEX" }), p("two", 15, { lineupSlot: "FLEX" }),
      p("0", 0, { position: "QB", lineupSlot: "QB" }),
    ];
    const qb = p("Q", 11, { position: "QB", isStarter: false, lineupSlot: null });
    const answer = lineupAssistantAnswer(league(starters, [qb]), NOW)!;
    expect(answer.swaps).toMatchObject([{ slotIndex: 4, gain: 11 }]);
    expect(answer.slotMoves).toHaveLength(2);
    expect(answer.adjustments).toEqual([{ player: starters[0], gain: -3 }, { player: starters[1], gain: 0 }]);
    expect(answer.gain).toBe(8);
  });

  it("separates rounding from a swap when the two displayed totals round in opposite directions", () => {
    const starters = [p("old", 10.004)];
    const bench = [p("new", 12.006, { isStarter: false, lineupSlot: null })];
    const answer = lineupAssistantAnswer(league(starters, bench), NOW)!;
    expect(answer).toMatchObject({ gain: 2.01, swaps: [{ gain: 2 }], adjustments: [], rounding: 0.01 });
  });

  it("returns null when the lineup is already best", () => {
    expect(lineupAssistantAnswer(league([p("a", 15), p("b", 12)], [p("c", 5, { isStarter: false, lineupSlot: null })]), NOW)).toBeNull();
  });

  it("compares the gain to the bar unrounded, so 1.46 does not round up into an offer", () => {
    expect(lineupAssistantAnswer(league([p("a", 10)], [p("c", 11.46, { isStarter: false, lineupSlot: null })]), NOW)).toBeNull();
    expect(lineupAssistantAnswer(league([p("a", 10)], [p("c", 11.5, { isStarter: false, lineupSlot: null })]), NOW)).not.toBeNull();
  });

  it("recommends swapping in a better bench player and reports the gain and win chance", () => {
    const answer = lineupAssistantAnswer(league([p("a", 15), p("b", 6)], [p("c", 13, { isStarter: false, lineupSlot: null })]), NOW)!;
    expect(answer.swaps).toHaveLength(1);
    expect(answer.swaps[0]).toMatchObject({ slot: "WR", gain: 7 });
    expect(answer.swaps[0]!.playerIn.playerId).toBe("c");
    expect(answer.swaps[0]!.playerOut.playerId).toBe("b");
    expect(answer.gain).toBe(7);
    expect(answer.winAfter!).toBeGreaterThan(answer.winBefore!);
  });

  it("swaps out a player on bye", () => {
    const answer = lineupAssistantAnswer(league([p("a", 15, { isBye: true }), p("b", 12)], [p("c", 8, { isStarter: false, lineupSlot: null })]), NOW)!;
    expect(answer.swaps[0]!.playerOut.playerId).toBe("a");
  });

  it("has no win chance without an opponent", () => {
    const answer = lineupAssistantAnswer(league([p("a", 4)], [p("c", 13, { isStarter: false, lineupSlot: null })], null), NOW)!;
    expect(answer.winBefore).toBeNull();
    expect(answer.winAfter).toBeNull();
  });

  it("reports the real substitution when the optimizer also moves a starter between slots", () => {
    // A is the WR starter (10), B sits at FLEX (20), bench C (15): the best lineup is B at WR, C at FLEX.
    const league = {
      starters: [p("A", 10, { lineupSlot: "WR" }), p("B", 20, { lineupSlot: "FLEX" })],
      bench: [p("C", 15, { isStarter: false, lineupSlot: null })],
      opponentTeam: null,
    } as unknown as Pick<League, "starters" | "bench" | "opponentTeam">;
    const answer = lineupAssistantAnswer(league, NOW)!;
    expect(answer.swaps).toHaveLength(1);
    expect(answer.swaps[0]!.playerIn.playerId).toBe("C");
    expect(answer.swaps[0]!.playerOut.playerId).toBe("A");
    expect(answer.swaps[0]!.gain).toBe(5);
    expect(answer.gain).toBe(5);
    // B stays a starter but has to move from FLEX up to WR.
    expect(answer.slotMoves.map((move) => [move.player.playerId, move.from, move.to])).toEqual([["B", "FLEX", "WR"]]);
  });

  it("treats a filled empty slot as the incoming player replacing nobody", () => {
    const answer = lineupAssistantAnswer(league([p("0", 0, { name: "", lineupSlot: "WR", position: "WR" }), p("b", 12)], [p("c", 9, { isStarter: false, lineupSlot: null })]), NOW)!;
    expect(answer.swaps[0]!.playerIn.playerId).toBe("c");
    expect(answer.swaps[0]!.playerOut.playerId).toBe("0");
  });

  it("attaches a QB recommendation to the empty QB row when WR stays empty", () => {
    const qb = p("0", 0, { position: "QB", lineupSlot: "QB" });
    const bench = p("candidate", 13, { position: "QB", isStarter: false, lineupSlot: null });
    const answer = lineupAssistantAnswer(league([qb, p("0", 0)], [bench]), NOW)!;
    expect(answer.swaps).toHaveLength(1);
    expect(answer.swaps[0]).toMatchObject({ slot: "QB", gain: 13 });
    expect(answer.swaps[0]!.playerOut).toBe(qb);
  });

  it("matches each repeated vacant WR row to its optimized player even after sorting by gain", () => {
    const starters = [p("0", 0), p("0", 0), p("0", 0)];
    const bench = [p("first", 9), p("second", 20)].map((player) => ({ ...player, isStarter: false, lineupSlot: null }));
    const optimized = optimizeLineup(starters, bench, NOW);
    const answer = lineupAssistantAnswer(league(starters, bench), NOW)!;
    expect(answer.swaps).toHaveLength(2);
    starters.forEach((row, index) => {
      const swap = answer.swaps.find(({ playerOut }) => playerOut === row);
      expect(swap?.playerIn.playerId ?? "0").toBe(optimized.starters[index]!.playerId);
    });
  });

  it("tracks the vacancy filled by a retained FLEX starter when another row stays empty", () => {
    const wr = p("0", 0);
    const flex = p("receiver", 20, { lineupSlot: "FLEX" });
    const qb = p("0", 0, { position: "QB", lineupSlot: "QB" });
    const rb = p("runner", 13, { position: "RB", isStarter: false, lineupSlot: null });
    const answer = lineupAssistantAnswer(league([wr, flex, qb], [rb]), NOW)!;
    expect(answer.swaps).toHaveLength(1);
    expect(answer.swaps[0]!.playerOut).toBe(wr);
    expect(answer.slotMoves).toMatchObject([{ player: { playerId: flex.playerId }, from: "FLEX", to: "WR" }]);
  });

  it("pairs each incoming player with an outgoing player of the same position", () => {
    // QB A (10) and WR B (20) start; bench QB C (15) and WR D (30). Each position gets its own upgrade.
    const league = {
      starters: [p("A", 10, { position: "QB", lineupSlot: "QB" }), p("B", 20, { lineupSlot: "WR" })],
      bench: [p("C", 15, { position: "QB", isStarter: false, lineupSlot: null }), p("D", 30, { isStarter: false, lineupSlot: null })],
      opponentTeam: null,
    } as unknown as Pick<League, "starters" | "bench" | "opponentTeam">;
    const answer = lineupAssistantAnswer(league, NOW)!;
    const byIn = Object.fromEntries(answer.swaps.map((swap) => [swap.playerIn.playerId, swap]));
    expect(byIn.C!.playerOut.playerId).toBe("A");
    expect(byIn.C!.gain).toBe(5);
    expect(byIn.D!.playerOut.playerId).toBe("B");
    expect(byIn.D!.gain).toBe(10);
    expect(answer.gain).toBe(15);
  });
});

vi.mock("@/components/ui/card", () => ({ Card: "div" }));
vi.mock("@/components/ui/badge", () => ({ Badge: "span" }));
vi.mock("@/components/ui/button", () => ({}));
vi.mock("@/components/ui/tabs", () => ({}));
vi.mock("@/components/ui/dialog", () => ({}));
vi.mock(import("../components/assistant-card"), async (original) => ({
  ...await original(),
  AssistantSheet: ({ children }) => createElement("div", null, children),
}));

describe("Current matchup recommendations", () => {
  const empty = (slot: string) => p("0", 0, { position: slot, lineupSlot: slot });
  const receiver = p("Receiver", 24, { lineupSlot: "FLEX" });
  const tight = p("Tight", 22, { position: "TE", lineupSlot: "FLEX" });
  const runner = p("Runner", 14, { position: "RB", isStarter: false, lineupSlot: null });
  const rush = p("Rush", 18, { position: "RB", isStarter: false, lineupSlot: null });
  const qb = p("Quarterback", 13, { position: "QB", isStarter: false, lineupSlot: null });

  it.each([
    { name: "direct QB vacancy", starters: [empty("QB"), empty("WR")], bench: [qb] },
    { name: "receiver leaves FLEX", starters: [empty("WR"), receiver, empty("QB")], bench: [runner] },
    { name: "TE leaves FLEX alongside a direct RB fill", starters: [empty("TE"), tight, empty("RB")], bench: [runner, rush] },
    { name: "independent chains from repeated FLEX slots", starters: [empty("WR"), empty("TE"), receiver, tight, empty("QB")], bench: [runner, rush] },
  ])("puts each start button at its optimized destination for $name", ({ starters, bench }) => {
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    try {
      const fixture = { ...league(starters, bench, null), teamActual: null, powerRankingsWeek: [], tradeTeams: [] } as unknown as League;
      const html = renderToStaticMarkup(createElement(Lineup, {
        league: fixture, dashboard: { strengthOfSchedule: [] } as unknown as Dashboard,
        onOpenMatchup: vi.fn(), linkedPlayerId: null, onOpenLinkedPlayer: vi.fn(),
      }));
      const rows = html.split('class="matchup-starter"').slice(1);
      const optimized = optimizeLineup(starters, bench, NOW);
      const answer = lineupAssistantAnswer(fixture, NOW)!;
      expect(answer.gain).toBe(bench.reduce((sum, player) => sum + player.projection!, 0));
      for (const swap of answer.swaps) {
        expect(swap.gain).toBe(swap.playerIn.projection);
        expect(eligibleForSlot(swap.playerIn.position, starters[swap.slotIndex]!.lineupSlot!)).toBe(true);
      }
      const expected = optimized.starters.map((player) =>
        bench.some((candidate) => candidate.playerId === player.playerId) ? [player.name] : [],
      );
      expect(expected.flat()).toHaveLength(bench.length);
      expect(rows.map((row) => Array.from(row.matchAll(/<span>Start ([^<]+)<\/span>/g), (m) => m[1]))).toEqual(expected);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
