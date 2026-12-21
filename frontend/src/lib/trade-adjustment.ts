// FantasyCalc's waiver adjustment: in an uneven trade, the side sending
// fewer pieces gains open roster spots, and each spot is worth roughly a
// waiver-wire pickup. That side is credited, for each of the other side's
// cheapest pieces up to the piece-count gap, about 70% of the piece's
// value capped near the value of a replacement pickup. The constants are
// FantasyCalc's, calibrated to their value scale — the scale every asset
// in this app carries. Equal piece counts (or an empty side) get nothing.
const WAIVER_VALUE_FRACTION = 0.6982;
const WAIVER_SPOT_CAP = 753;
const WAIVER_SPOT_CAP_STEP = 0.23;

export type WaiverAdjustmentAsset = { value: number };

export function waiverAdjustments(
  give: ReadonlyArray<WaiverAdjustmentAsset>,
  get: ReadonlyArray<WaiverAdjustmentAsset>,
): { give: number; get: number } {
  if (give.length === 0 || get.length === 0 || give.length === get.length) {
    return { give: 0, get: 0 };
  }
  const fewerIsGive = give.length < get.length;
  const more = fewerIsGive ? get : give;
  const gap = Math.abs(give.length - get.length);
  const cheapest = [...more]
    .sort((a, b) => a.value - b.value)
    .slice(0, gap);
  const credit = cheapest.reduce(
    (sum, asset, index) => sum + Math.floor(Math.min(
      asset.value * WAIVER_VALUE_FRACTION,
      WAIVER_SPOT_CAP + index * WAIVER_SPOT_CAP_STEP,
    )),
    0,
  );
  return fewerIsGive ? { give: credit, get: 0 } : { give: 0, get: credit };
}

/**
 * What each team in a completed trade received, with the waiver adjustment
 * the trade dialog applies. In a two-team trade each team sent what the other
 * received, so the adjustment credited to a side's package is added to the
 * team that received it. Trades with more teams have no single counterpart
 * and keep their raw totals.
 */
export function adjustedReceivedTotals(
  received: ReadonlyArray<ReadonlyArray<WaiverAdjustmentAsset>>,
): number[] {
  const totals = received.map((assets) => assets.reduce((sum, asset) => sum + asset.value, 0));
  const [first, second] = received;
  if (received.length !== 2 || !first || !second) return totals;
  // From the first team's side: it gave what the second received, and got its own package.
  const adjustment = waiverAdjustments(second, first);
  return [(totals[0] ?? 0) + adjustment.get, (totals[1] ?? 0) + adjustment.give];
}
