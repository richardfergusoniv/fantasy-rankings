import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { eligibleForSlot, optimizeLineup } from "../../../api/_lib/lineup-optimizer";
import { forecastTotal, Lineup } from "./lineup";
import { lineupAssistantAnswer } from "./lineup-assistant";
import type { Dashboard, League, RosterPlayer } from "../dashboard-types";

const NOW = Date.parse("2026-11-15T15:00:00Z");
const p = (id: string, projection: number | null, over: Partial<RosterPlayer> = {}): RosterPlayer => ({
  playerId: id, name: id, team: "KC", position: "WR", lineupSlot: "WR", isStarter: true, rank: null, projection, projectionSource: null, actual: null,
  gamePhase: "pregame", gameTime: "2026-11-15T18:00:00Z", gamePeriod: null, gameClockSeconds: null, opponent: "LV", isAway: false, isBye: false, injuryStatus: null,
  defenseComponents: null, projectionComponents: null, ...over,
}) as RosterPlayer;
const league = (starters: RosterPlayer[], bench: RosterPlayer[], opp: RosterPlayer[] | null = [p("x", 20)]) =>
  ({ starters, bench, opponentTeam: opp ? { name: "Rivals", teamActual: null, teamProjection: null, starters: opp, bench: [] } : null }) as unknown as Pick<League, "starters" | "bench" | "opponentTeam">;

function renderMatchup(fixture: ReturnType<typeof league>) {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  try {
    return renderToStaticMarkup(createElement(Lineup, {
      league: { ...fixture, teamActual: null, powerRankingsWeek: [], tradeTeams: [] } as unknown as League,
      dashboard: { strengthOfSchedule: [] } as unknown as Dashboard,
      onOpenMatchup: vi.fn(), linkedPlayerId: null, onOpenLinkedPlayer: vi.fn(),
    }));
  } finally {
    vi.restoreAllMocks();
  }
}

describe("lineupAssistantAnswer", () => {
  it.each([
    { runner: 10, tight: 7, kicker: 0, upgrade: 0, rival: p("Rival", 19), gain: 4, winAfter: null },
    { runner: 0, tight: null, kicker: 4, upgrade: 14, rival: p("Rival", 19), gain: 7, winAfter: 35.3 },
    { runner: 0, tight: null, kicker: 1, upgrade: 10, rival: p("Rival", 14, { position: "QB", lineupSlot: "QB" }), gain: 6, winAfter: 34.7 },
  ])("counts the retained runner once across FLEX slots ($runner, $upgrade)", ({ runner, tight, kicker, upgrade, rival, gain, winAfter }) => {
    const starters = [
      p("Wide", 1, { lineupSlot: "FLEX", injuryStatus: "Out" }),
      p("Runner", runner, { position: "RB", lineupSlot: "WRRB_FLEX" }),
      p("Back", 2, { position: "RB", lineupSlot: "SUPER_FLEX", injuryStatus: "Out" }),
    ];
    const bench = [p("Tight", tight, { position: "TE", lineupSlot: null, isStarter: false })];
    if (upgrade) {
      starters.push(p("Old", kicker, { position: "K", lineupSlot: "K" }));
      bench.push(p("New", upgrade, { position: "K", lineupSlot: null, isStarter: false }));
    }
    const fixture = league(starters, bench, upgrade ? [rival] : null);
    expect(lineupAssistantAnswer(fixture, NOW)).toMatchObject({
      swaps: upgrade ? [{ gain: upgrade - kicker }, { gain: -1 }] : [{ gain: 6 }],
      adjustments: [{ player: starters[2], gain: -2 }], unexplained: 0, rounding: 0, gain, winAfter,
    });
    const html = renderMatchup(fixture);
    expect(html).toContain("SUPER FLEX: Back removed");
    expect(html).not.toMatch(/Invalid forecast|Rounding|\+-/);
    if (winAfter) expect(html).toContain(`→ ${winAfter}%`);
  });

  it.each([
    // Duplicate WR projection, current K, bench K, bench WR, swap, residual, displayed difference.
    [3, 1, 12, null, 11, -3, 8],
    [3, 1, 8.00493, 3.00004, 7, 0.01, 7.01],
    [0.00004, 1.005, 12.004, null, 11, -0.01, 10.99],
    [0.004, 1.005, 12.004, null, 11, 0, 11],
    [0, 1, 12, null, 11, 0, 11],
  ])("flags duplicate starters even at zero or sub-cent projections (%s, %s, %s)", (wr, old, next, other, swap, residual, gain) => {
    const starters = [p("Same", wr), p("Same", wr), p("Old", old, { position: "K", lineupSlot: "K" })];
    const bench = [p("New", next, { position: "K", lineupSlot: null, isStarter: false })];
    if (other !== null) bench.unshift(p("Other", other, { lineupSlot: null, isStarter: false }));
    const fixture = league(starters, bench, [p("Rival", 19)]);
    expect(lineupAssistantAnswer(fixture, NOW)).toMatchObject({
      swaps: [{ gain: swap }], adjustments: [], invalidForecast: true, unexplained: residual,
      rounding: 0, gain, winBefore: null, winAfter: null,
    });
    const html = renderMatchup(fixture);
    const amount = (residual > 0 ? "+" : "") + residual.toFixed(2);
    expect(html).toContain(`Invalid forecast</dt><dd>${amount} pts`);
    expect(html).toContain(`Forecast difference</dt><dd>+${gain.toFixed(2)} pts`);
    expect(html).not.toMatch(/Points added|Win chance|Win probability|Rounding|-0\.00 pts/);
  });

  it.each([[1.004, 5.02, 0.02], [1.006, 5.03, -0.02]])(
    "reconciles five vacant rows filled at %s without treating cents as invalid",
    (projection, gain, rounding) => {
      const starters = Array.from({ length: 5 }, () => p("0", 0));
      const bench = starters.map((_, i) => p(String(i + 1), projection, { lineupSlot: null, isStarter: false }));
      const answer = lineupAssistantAnswer(league(starters, bench), NOW)!;
      expect(answer.swaps).toHaveLength(5);
      expect(answer).toMatchObject({ adjustments: [], invalidForecast: false, unexplained: 0, gain, rounding });
    },
  );

  it("accounts for a starter lost outside the two swaps in the audit lineup", () => {
    const starters = [
      p("Unavailable", 2.3, { injuryStatus: "Out" }), p("Keep", 20, { lineupSlot: "FLEX" }),
      p("QB", 15, { position: "QB", lineupSlot: "QB" }), p("K", 5, { position: "K", lineupSlot: "K" }),
      p("RB", 22, { position: "RB", lineupSlot: "RB" }), p("TE", 21.33, { position: "TE", lineupSlot: "TE" }),
    ];
    const bench = [
      p("First", 26.1, { position: "QB", isStarter: false, lineupSlot: null }),
      p("Second", 7.6, { position: "K", isStarter: false, lineupSlot: null }),
    ];
    const fixture = league(starters, bench, null);
    const answer = lineupAssistantAnswer(fixture, NOW)!;
    expect(forecastTotal(starters, NOW)).toBe(85.63);
    expect(forecastTotal(optimizeLineup(starters, bench, NOW).starters, NOW)).toBe(97.03);
    expect(answer.swaps.map(({ gain }) => gain)).toEqual([11.1, 2.6]);
    expect(answer.adjustments).toEqual([{ slot: "WR", player: starters[0], gain: -2.3 }]);
    expect(answer.rounding).toBe(0);
    expect(answer.gain).toBe(11.4);

    const html = renderMatchup(fixture);
    expect(html.match(/class="matchup-swap"/g)).toHaveLength(2);
    expect(html).toContain("+11.10 pts");
    expect(html).toContain("+2.60 pts");
    expect(html).toContain("WR: Unavailable removed");
    expect(html).toContain("-2.30 pts");
    expect(html).toContain("+11.40 pts");
    expect(html).not.toContain("Rounding");
  });

  it("keeps separate repeated-slot removals including zero and negative forecasts", () => {
    const starters = [
      ...[0, 2.3, -1].map((value, i) => p("out" + i, value, { injuryStatus: "Out" })),
      ...[15, 16, 17].map((value, i) => p("keep" + i, value, { lineupSlot: "FLEX" })),
      p("0", 0, { position: "QB", lineupSlot: "QB" }),
    ];
    const bench = [p("fill", 10, { position: "QB", lineupSlot: null, isStarter: false })];
    const answer = lineupAssistantAnswer(league(starters, bench), NOW)!;
    expect(answer.swaps).toMatchObject([{ slotIndex: 6, gain: 10 }]);
    expect(answer.adjustments.map(({ player, gain }) => [player.playerId, gain])).toEqual([
      ["out0", 0], ["out1", -2.3], ["out2", 1],
    ]);
    expect(answer.gain).toBe(8.7);
    expect(answer.rounding).toBe(0);
  });

  it.each([
    [13.85, 7.55, 11.4, 0],
    [13.854, 7.554, 11.41, 0.01],
    [13.846, 7.546, 11.39, -0.01],
  ])("reconciles fractional swaps %s and %s without changing either gain", (a, b, gain, rounding) => {
    const starters = [p("A", 5), p("B", 5), p("Keep", 20, { lineupSlot: "FLEX" })];
    const bench = [a, b].map((value, i) => p("in" + i, value, { isStarter: false, lineupSlot: null }));
    const answer = lineupAssistantAnswer(league(starters, bench), NOW)!;
    expect(answer.swaps.map((swap) => swap.gain)).toEqual([8.85, 2.55]);
    expect(answer.adjustments).toEqual([]);
    expect(answer.rounding).toBe(rounding);
    expect(answer.gain).toBe(gain);
  });

  it("does not flag independent four-decimal forecast rounding as invalid", () => {
    const fixture = league([p("old", 5.004951)], [p("new", 7.004949, { isStarter: false, lineupSlot: null })]);
    expect(lineupAssistantAnswer(fixture, NOW)).toMatchObject({ gain: 2, unexplained: 0, rounding: 0 });
  });

  it("subtracts the displayed team totals before reconciling the components", () => {
    const starters = [p("old", 5.004)];
    const bench = [p("new", 7.996, { isStarter: false, lineupSlot: null })];
    // 8.00 - 5.00 = 3.00, while the individual swap adds 2.992 points.
    const fixture = league(starters, bench);
    expect(lineupAssistantAnswer(fixture, NOW)).toMatchObject({
      swaps: [{ gain: 2.99 }], gain: 3, rounding: 0.01, adjustments: [], invalidForecast: false,
    });
    const html = renderMatchup(fixture);
    expect(html).toContain("Rounding</dt><dd>+0.01 pts");
    expect(html).toContain("Win chance");
    expect(html).not.toContain("Invalid forecast");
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
vi.mock("../components/assistant-card", async (importOriginal) => ({
  ...await importOriginal<typeof import("../components/assistant-card")>(),
  AssistantSheet: ({ children }: { children: React.ReactNode }) => children,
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
