import { describe, expect, it } from "vitest";
import { optimizeLineup } from "../../../api/_lib/lineup-optimizer";
import { lineupAssistantAnswer } from "./lineup-assistant";
import type { League, RosterPlayer } from "../dashboard-types";

const NOW = Date.parse("2026-11-15T15:00:00Z");
const p = (id: string, projection: number, over: Partial<RosterPlayer> = {}): RosterPlayer => ({
  playerId: id, name: id, team: "KC", position: "WR", lineupSlot: "WR", isStarter: true, rank: null, projection, projectionSource: null, actual: null,
  gamePhase: "pregame", gameTime: "2026-11-15T18:00:00Z", gamePeriod: null, gameClockSeconds: null, opponent: "LV", isAway: false, isBye: false, injuryStatus: null,
  defenseComponents: null, projectionComponents: null, ...over,
}) as RosterPlayer;
const league = (starters: RosterPlayer[], bench: RosterPlayer[], opp: RosterPlayer[] | null = [p("x", 20)]) =>
  ({ starters, bench, opponentTeam: opp ? { name: "Rivals", teamActual: null, teamProjection: null, starters: opp, bench: [] } : null }) as unknown as Pick<League, "starters" | "bench" | "opponentTeam">;

describe("lineupAssistantAnswer", () => {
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
