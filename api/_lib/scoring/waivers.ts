import { isPositionHole } from "./blend.js";
import { CLOSE_CALL, waiverLabelPct, waiverLabelWeek } from "./labels.js";
import { round2 } from "./math.js";
import type { ScoreReason, WaiverResult, WindowScore } from "./types.js";
import type { ScoringWeightsParams } from "./weights.js";

export type WaiverValueWindowInput = {
  starterValueBefore: number;
  starterValueAfter: number;
  benchValueBefore: number;
  benchValueAfter: number;
};

export type ScoreWaiverInput = {
  addName: string;
  dropName: string | null;
  addPosition: string;
  week: {
    lineupBefore: number;
    lineupAfter: number;
  };
  seasonLong: WaiverValueWindowInput;
  dynasty?: WaiverValueWindowInput;
  needPos?: number;
  positionRank?: number;
  teamCount?: number;
  weights?: ScoringWeightsParams;
  isDynasty?: boolean;
  reasonExtras?: ScoreReason[];
};

function pctWindow(args: {
  before: WaiverValueWindowInput;
  reasons: ScoreReason[];
  factor: string;
}): WindowScore {
  // Pure value: the whole roster counts the same, starter or bench. The score
  // is the roster's total value change as a percent of its total value before.
  const totalBefore = args.before.starterValueBefore + args.before.benchValueBefore;
  const totalAfter = args.before.starterValueAfter + args.before.benchValueAfter;
  const gain = totalAfter - totalBefore;
  const pct = round2((gain / Math.max(1, totalBefore)) * 100);
  return {
    score: pct,
    label: waiverLabelPct(pct),
    metric: "gain_pct_of_roster",
    reasons: [
      ...args.reasons,
      {
        factor: args.factor,
        source: "fantasycalc",
        effect: `Gain ${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% of roster value`,
      },
    ],
  };
}

/**
 * Waiver scores for Week N / Season Long / Dynasty.
 * Drop candidate is chosen by the caller (lowest-value bench outside best lineup).
 */
export function scoreWaiver(input: ScoreWaiverInput): WaiverResult {
  const need = input.needPos ?? 0;
  const hole =
    typeof input.positionRank === "number" && typeof input.teamCount === "number"
      ? isPositionHole(input.positionRank, input.teamCount)
      : false;

  const baseReasons: ScoreReason[] = [...(input.reasonExtras ?? [])];
  if (need > 0 || hole) {
    baseReasons.push({
      factor: "positional_need",
      source: "power_rankings",
      effect: hole
        ? `Fills your weakest position (${input.addPosition})`
        : `Positional need ${input.addPosition} ${(need * 100).toFixed(0)}%`,
    });
  }

  const weekDelta = round2(input.week.lineupAfter - input.week.lineupBefore);
  const week: WindowScore = {
    score: weekDelta,
    label: waiverLabelWeek(weekDelta),
    metric: "lineup_points_gained",
    reasons: [
      ...baseReasons,
      {
        factor: "week_delta",
        source: "optimizeTradeRoster",
        effect: input.dropName
          ? `Add ${input.addName}, drop ${input.dropName}: ${weekDelta >= 0 ? "+" : ""}${weekDelta.toFixed(1)} pts`
          : `Add ${input.addName}: ${weekDelta >= 0 ? "+" : ""}${weekDelta.toFixed(1)} pts`,
      },
    ],
  };

  const seasonLong = pctWindow({
    before: input.seasonLong,
    reasons: baseReasons,
    factor: "season_long_gain",
  });

  const result: WaiverResult = { week, seasonLong };

  if (input.isDynasty && input.dynasty) {
    result.dynasty = pctWindow({
      before: input.dynasty,
      reasons: baseReasons,
      factor: "dynasty_gain",
    });
  }

  return result;
}

/** True when two waiver adds are within the close-call band. */
export function waiverCloseCall(
  a: WindowScore,
  b: WindowScore,
  kind: "week" | "pct",
): boolean {
  const threshold = kind === "week" ? CLOSE_CALL.waiverWeekPts : CLOSE_CALL.waiverPct;
  return Math.abs(a.score - b.score) <= threshold;
}
