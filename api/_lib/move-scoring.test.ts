import { describe, expect, it } from "vitest";
import {
  assertLabelsNotRefit,
  blendProjection,
  correlatedWinProbability,
  lineupVariance,
  outscoreChance,
  pairCorrelation,
  projectionSigma,
  scoreStartSit,
  scoreTrade,
  scoreWaiver,
  scorecardDriftFlags,
  shouldPromoteWeights,
  shrinkAndCap,
  sigma30ForValue,
  startSitLabel,
  MOVE_SCORING_WINDOW_PROMPTS,
  resolveScoringWindow,
  tradeFairnessZ,
  SCORING_WEIGHTS,
} from "./move-scoring.js";

describe("resolveScoringWindow", () => {
  it("defaults a dynasty league to the dynasty window when nothing is specified", () => {
    expect(resolveScoringWindow({ isDynasty: true })).toBe("dynasty");
    expect(resolveScoringWindow({ isDynasty: false })).toBe("week");
    expect(resolveScoringWindow({})).toBe("week");
    expect(resolveScoringWindow({ isDynasty: null })).toBe("week");
  });

  it("keeps explicit windows and horizons ahead of the league default", () => {
    expect(resolveScoringWindow({ scoringWindow: "week", isDynasty: true })).toBe("week");
    expect(resolveScoringWindow({ scoringWindow: "season_long", isDynasty: true })).toBe("season_long");
    expect(resolveScoringWindow({ horizon: "week", isDynasty: true })).toBe("week");
    expect(resolveScoringWindow({ horizon: "ros", isDynasty: true })).toBe("season_long");
    expect(resolveScoringWindow({ horizon: "dynasty", isDynasty: false })).toBe("dynasty");
  });
});

describe("win-chance role ranks", () => {
  it("treats explicit null WR/RB ranks as OTHER, not WR1/RB1", () => {
    const mine = [
      { playerId: "qb", position: "QB", team: "KC", pStar: 20, opponentTeam: "LV" },
      { playerId: "wr3", position: "WR", team: "KC", pStar: 8, opponentTeam: "LV", wrRankOnTeam: null as 1 | 2 | null },
    ];
    const theirs = [
      { playerId: "oqb", position: "QB", team: "LV", pStar: 18, opponentTeam: "KC" },
      { playerId: "ow", position: "WR", team: "LV", pStar: 12, opponentTeam: "KC", wrRankOnTeam: 1 as const },
    ];
    // QB + WR3 same team should use default ρ=0, not QB-WR1 0.35.
    const withDepth = correlatedWinProbability(mine, theirs);
    const withWr1 = correlatedWinProbability(
      [
        mine[0]!,
        { playerId: "wr1", position: "WR", team: "KC", pStar: 8, opponentTeam: "LV", wrRankOnTeam: 1 as const },
      ],
      theirs,
    );
    expect(withDepth).not.toBe(withWr1);
  });
});

describe("start/sit EXAMPLE (FLEX half-PPR WR A vs WR B)", () => {
  it("matches the spec walkthrough numbers", () => {
    // V 13.2 / 12.8; U 13.5 / 9.9; WR w_v = 0.25
    const pA = 0.25 * 13.2 + 0.75 * 13.5;
    const pB = 0.25 * 12.8 + 0.75 * 9.9;
    expect(pA).toBeCloseTo(13.43, 1);
    expect(pB).toBeCloseTo(10.63, 1);

    const sigmaA = projectionSigma(pA, SCORING_WEIGHTS.spreadA.WR, SCORING_WEIGHTS.spreadB.WR);
    const sigmaB = projectionSigma(pB, SCORING_WEIGHTS.spreadA.WR, SCORING_WEIGHTS.spreadB.WR);
    expect(sigmaA).toBeCloseTo(8.23, 1);
    expect(sigmaB).toBeCloseTo(7.14, 1);

    const chanceA = outscoreChance(pA, sigmaA, pB, sigmaB);
    const chanceB = outscoreChance(pB, sigmaB, pA, sigmaA);
    expect(chanceA).toBeCloseTo(60, 0);
    expect(chanceB).toBeCloseTo(40, 0);
    expect(startSitLabel(chanceA, false)).toBe("Start");
    expect(startSitLabel(chanceB, false)).toBe("Sit");
  });

  it("scoreStartSit returns Start for WR A over WR B", () => {
    const result = scoreStartSit({
      player: {
        playerId: "a",
        name: "WR A",
        position: "WR",
        vegasProjection: 13.2,
        usageProjection: 13.5,
        usageGames: 5,
      },
      alternative: {
        playerId: "b",
        name: "WR B",
        position: "WR",
        vegasProjection: 12.8,
        usageProjection: 9.9,
        usageGames: 5,
      },
    });
    expect(result.week.score).toBeGreaterThanOrEqual(55);
    expect(result.week.score).toBeLessThan(70);
    expect(result.week.label).toBe("Start");
    expect(result.week.metric).toBe("win_the_slot_chance");
  });

  it("labels unavailable players Sit", () => {
    const result = scoreStartSit({
      player: {
        playerId: "out",
        name: "Hurt",
        position: "RB",
        vegasProjection: 15,
        usageProjection: 14,
        usageGames: 5,
        injuryStatus: "Out",
      },
      alternative: {
        playerId: "ok",
        name: "Healthy",
        position: "RB",
        vegasProjection: 10,
        usageProjection: 10,
        usageGames: 5,
      },
    });
    expect(result.week.label).toBe("Sit");
    expect(result.week.score).toBe(0);
  });

  it("tilts a close flex call toward variance when the lineup is an underdog", () => {
    const rb = {
      playerId: "rb",
      name: "Safe RB",
      position: "RB",
      vegasProjection: 13,
      usageProjection: 13,
      usageGames: 5,
    };
    const wr = {
      playerId: "wr",
      name: "Volatile WR",
      position: "WR",
      vegasProjection: 12.5,
      usageProjection: 12.5,
      usageGames: 5,
    };
    const toWin = (pStar: number, position: string) => ({
      playerId: position,
      position,
      team: "KC",
      pStar,
      opponentTeam: "LV",
    });
    // Opponent is much stronger — the user's lineup wins ~4%.
    const opponent = [
      { playerId: "oqb", position: "QB", team: "LV", pStar: 22, opponentTeam: "KC" },
      { playerId: "orb", position: "RB", team: "LV", pStar: 16, opponentTeam: "KC" },
    ];
    const result = scoreStartSit({
      player: rb,
      alternative: wr,
      yourLineupWithPlayer: [toWin(13, "RB")],
      yourLineupWithAlternative: [toWin(12.5, "WR")],
      opponentLineup: opponent,
    });
    // The means are a close call and the win chances sit inside the band, so
    // the underdog context picks the higher-sigma WR.
    expect(result.week.closeCall).toBe(true);
    expect(result.week.tiebreak?.rule).toBe("flex_matchup_variance");
    expect(result.week.tiebreak?.pickAfter).toBe("wr");
  });

  it("uses Strong start when there is no eligible backup", () => {
    const result = scoreStartSit({
      player: {
        playerId: "only",
        name: "Stud",
        position: "QB",
        vegasProjection: 20,
        usageProjection: 18,
        usageGames: 5,
      },
      alternative: null,
    });
    expect(result.week.label).toBe("Strong start");
    expect(result.week.reasons.some((r) => r.factor === "no_eligible_backup")).toBe(true);
  });
});

describe("waivers EXAMPLE (add RB C, drop WR D)", () => {
  it("matches Week N / Season Long / Dynasty labels", () => {
    const result = scoreWaiver({
      addName: "RB C",
      dropName: "WR D",
      addPosition: "RB",
      needPos: 0.2,
      isDynasty: true,
      week: { lineupBefore: 9.1, lineupAfter: 11.4 },
      seasonLong: {
        starterValueBefore: 38_000,
        starterValueAfter: 38_000 + 1_100,
        benchValueBefore: 0,
        benchValueAfter: 700,
      },
      dynasty: {
        // Dynasty: C 2100 vs D 2600 → the swap loses 500 of total roster value;
        // EXAMPLE: gain −500 / 54,600 = −0.9%
        starterValueBefore: 52_000,
        starterValueAfter: 52_000,
        benchValueBefore: 2_600,
        benchValueAfter: 2_100,
      },
    });

    expect(result.week.score).toBeCloseTo(2.3, 1);
    expect(result.week.label).toBe("Add");

    // Pure value: gain = (39,100 + 700) − (38,000 + 0) = 1,800; 1800/38000 = 4.74%
    expect(result.seasonLong.score).toBeCloseTo(4.7, 0);
    expect(result.seasonLong.label).toBe("Add");

    // Gain = (52,000 + 2,100) − (52,000 + 2,600) = −500; −500/54600 ≈ −0.92%
    expect(result.dynasty?.score).toBeCloseTo(-0.9, 0);
    expect(result.dynasty?.label).toBe("Pass");
  });
});

describe("trades EXAMPLE fair-trade z-score", () => {
  it("matches Season Long Fair band for WR F vs RB G", () => {
    // Give 5200, Get 5600; σ F=1025 G=1060; z = 400/√(1025²+1060²) ≈ 0.27
    const give = [{ playerId: "f", name: "WR F", position: "WR", value: 5_200 }];
    const get = [{ playerId: "g", name: "RB G", position: "RB", value: 5_600 }];
    const fair = tradeFairnessZ(give, get, "season_long", "in_season");
    expect(fair.gap).toBe(400);
    expect(fair.gapPct).toBeCloseTo(7.1, 0);
    expect(fair.z).toBeCloseTo(0.27, 1);
    expect(fair.band).toBe("Fair");

    // Cross-check σ₃₀ formula
    expect(sigma30ForValue(5_200, "season_long", "in_season")).toBeCloseTo(567 + 0.088 * 5_200, 0);
  });

  it("matches Dynasty Fair band including a pick", () => {
    const give = [{ playerId: "f", name: "WR F", position: "WR", value: 6_800 }];
    const get = [
      { playerId: "g", name: "RB G", position: "RB", value: 4_900 },
      { playerId: "p", name: "2027 2nd", position: "PICK", value: 1_300 },
    ];
    const fair = tradeFairnessZ(give, get, "dynasty", "in_season");
    expect(fair.gap).toBe(-600);
    expect(fair.gapPct).toBeCloseTo(-8.8, 0);
    expect(fair.z).toBeCloseTo(-0.61, 1);
    expect(fair.band).toBe("Fair");
  });

  it("scoreTrade labels Season Long Accept for the EXAMPLE", () => {
    const result = scoreTrade({
      week: { yourLineupBefore: 128.4, yourLineupAfter: 130.1 },
      seasonLong: {
        give: [{ playerId: "f", name: "WR F", position: "WR", value: 5_200 }],
        get: [{ playerId: "g", name: "RB G", position: "RB", value: 5_600 }],
        yourStarterValueBefore: 0,
        yourStarterValueAfter: 650,
        yourPowerRankBefore: 5,
        yourPowerRankAfter: 4,
        fillsHole: true,
      },
      phase: "in_season",
    });
    expect(result.week.label).toBe("Accept");
    expect(result.week.score).toBeCloseTo(1.7, 1);
    expect(result.seasonLong.label).toBe("Accept");
    expect(result.fairness?.band).toBe("Fair");
  });
});

describe("correlated win chance", () => {
  it("raises variance for QB+WR1 stack on the same team", () => {
    const stackedYours = [
      { playerId: "qb", position: "QB", team: "KC", pStar: 20, opponentTeam: "LV" },
      { playerId: "wr", position: "WR", team: "KC", pStar: 15, opponentTeam: "LV", wrRankOnTeam: 1 as const },
    ];
    const unstackedYours = [
      stackedYours[0]!,
      { ...stackedYours[1]!, team: "SF", opponentTeam: "LAR" },
    ];
    expect(pairCorrelation(stackedYours[0]!, stackedYours[1]!)).toBeCloseTo(0.35, 5);
    expect(lineupVariance(stackedYours).variance).toBeGreaterThan(
      lineupVariance(unstackedYours).variance,
    );
  });

  it("applies DST vs opposing QB negative correlation", () => {
    const dst = { playerId: "dst", position: "DST", team: "BAL", pStar: 12, opponentTeam: "CIN" };
    const qb = { playerId: "qb", position: "QB", team: "CIN", pStar: 18, opponentTeam: "BAL" };
    expect(pairCorrelation(dst, qb)).toBeLessThan(0);
    // Unequal means so Φ(μ/σ) can move when ρ changes (equal means → Φ(0)=0.5).
    const p = correlatedWinProbability([dst], [qb]);
    expect(p).toBeGreaterThan(0);
    expect(p).toBeLessThan(0.5);
  });
});

describe("calibration guardrails", () => {
  it("shrinks toward prior and caps the step", () => {
    const next = shrinkAndCap({
      observed: 1.0,
      prior: 0.25,
      current: 0.25,
      n: 50,
      k: 300,
      maxStep: 0.05,
    });
    // Raw shrink ≈ (50*1 + 300*0.25)/350 ≈ 0.357; capped at 0.30
    expect(next).toBeCloseTo(0.3, 5);
  });

  it("blocks promote before 3 snapshot weeks", () => {
    const decision = shouldPromoteWeights({
      snapshotWeekCount: 2,
      activeHoldout: { playerGames: 400, rmse: 8, brier: 0.2 },
      candidateHoldout: { playerGames: 400, rmse: 7, brier: 0.19 },
    });
    expect(decision.promote).toBe(false);
  });

  it("blocks promote without enough holdout player-games", () => {
    const decision = shouldPromoteWeights({
      snapshotWeekCount: 5,
      activeHoldout: { playerGames: 200, rmse: 8, brier: 0.2 },
      candidateHoldout: { playerGames: 200, rmse: 7, brier: 0.19 },
    });
    expect(decision.promote).toBe(false);
  });

  it("blocks promote when RMSE gain is under 0.05", () => {
    const decision = shouldPromoteWeights({
      snapshotWeekCount: 5,
      activeHoldout: { playerGames: 400, rmse: 8.0, brier: 0.2 },
      candidateHoldout: { playerGames: 400, rmse: 7.96, brier: 0.19 },
    });
    expect(decision.promote).toBe(false);
  });

  it("blocks promote when Brier worsens", () => {
    const decision = shouldPromoteWeights({
      snapshotWeekCount: 5,
      activeHoldout: { playerGames: 400, rmse: 8.0, brier: 0.2 },
      candidateHoldout: { playerGames: 400, rmse: 7.5, brier: 0.25 },
    });
    expect(decision.promote).toBe(false);
  });

  it("promotes when holdout clears all guardrails", () => {
    const decision = shouldPromoteWeights({
      snapshotWeekCount: 5,
      activeHoldout: { playerGames: 400, rmse: 8.0, brier: 0.2 },
      candidateHoldout: { playerGames: 400, rmse: 7.5, brier: 0.19 },
    });
    expect(decision.promote).toBe(true);
  });

  it("never allows label auto-refit", () => {
    expect(() => assertLabelsNotRefit()).not.toThrow();
  });

  it("flags Strong start drift below 65%", () => {
    const flags = scorecardDriftFlags({
      strongStartHitRate: 0.6,
      strongStartPairs: 60,
      startHitRate: null,
      startPairs: 0,
      flexHitRate: null,
      flexPairs: 0,
      tiebreakBeatRate: null,
      tiebreakCases: 0,
    });
    expect(flags.some((f) => f.measure === "strong_start" && f.flagged)).toBe(true);
  });
});

describe("K and DEF spread constants", () => {
  it("gives a kicker his own sigma instead of a receiver's", () => {
    const blend = blendProjection({ playerId: "k1", name: "Kicker", position: "K", vegasProjection: 9 });
    expect(blend.pStar).toBeCloseTo(9, 5);
    // K constants: 3.6 + 0.16 * 9 = 5.04. WR's would give 6.51.
    expect(blend.moments.sigma).toBeCloseTo(5.04, 2);
  });

  it("gives a defense its own sigma instead of a receiver's", () => {
    const blend = blendProjection({ playerId: "d1", name: "Defense", position: "DEF", vegasProjection: 8 });
    // DEF constants: 4.4 + 0.26 * 8 = 6.48. WR's would give 6.12.
    expect(blend.moments.sigma).toBeCloseTo(6.48, 2);
  });

  it("falls back to WR constants when a stored weights row predates the K/DEF entries", () => {
    const stale = JSON.parse(JSON.stringify(SCORING_WEIGHTS)) as typeof SCORING_WEIGHTS;
    delete (stale.spreadA as Record<string, number>).K;
    delete (stale.spreadB as Record<string, number>).K;
    const blend = blendProjection({ playerId: "k1", name: "Kicker", position: "K", vegasProjection: 9 }, { weights: stale });
    expect(blend.moments.sigma).toBeCloseTo(6.51, 2);
  });
});

describe("window prompts", () => {
  it("never mentions wind: no tool produces it", () => {
    for (const prompt of Object.values(MOVE_SCORING_WINDOW_PROMPTS)) {
      expect(prompt.toLowerCase()).not.toContain("wind");
    }
  });
});

describe("no-history blend fallback", () => {
  it("sets w_v = 1 with fewer than 2 usage games", () => {
    const blend = blendProjection({
      playerId: "rookie",
      name: "Rookie",
      position: "WR",
      vegasProjection: 12,
      usageProjection: 8,
      usageGames: 1,
    });
    expect(blend.wV).toBe(1);
    expect(blend.pStar).toBeCloseTo(12, 5);
  });
});
