/** FAAB a roster had left going into a week's waivers: the budget, less every winning bid in earlier weeks, with FAAB moved in earlier trades. */
export function faabRemaining(budget: number, transactionsByWeek: ReadonlyMap<number, readonly SleeperWaiverTransaction[]>, rosterId: number, week: number): number {
  let spent = 0;
  for (const [transactionWeek, transactions] of transactionsByWeek) {
    if (transactionWeek >= week) continue;
    for (const transaction of transactions) {
      if (transaction.status !== "complete") continue;
      if (transaction.type === "waiver" && transaction.roster_ids?.includes(rosterId)) spent += transaction.settings?.waiver_bid ?? 0;
      if (transaction.type === "trade") {
        for (const transfer of transaction.waiver_budget ?? []) {
          if (transfer.sender === rosterId) spent += transfer.amount ?? 0;
          if (transfer.receiver === rosterId) spent -= transfer.amount ?? 0;
        }
      }
    }
  }
  return Math.max(0, budget - spent);
}

export type SleeperWaiverTransaction = {
  type?: string;
  status?: string;
  roster_ids?: number[] | null;
  adds?: Record<string, number> | null;
  drops?: Record<string, number> | null;
  settings?: { waiver_bid?: number } | null;
  /** FAAB that changed hands in a trade. */
  waiver_budget?: Array<{ sender?: number; receiver?: number; amount?: number }> | null;
};

type History = ReadonlyMap<number, readonly SleeperWaiverTransaction[]>;
type Priority = "rolling" | "reverse_standings";
export type Claim = { bid: number | null; budgetLeft: number | null; priority: Priority | null };

export function waiverWindow(args: {
  history: History;
  week: number;
  rosterId: number;
  budget: number | null;
  spent: number;
  mode: string | null;
  lastPriorityUsed: number;
  reverseOrder: readonly number[];
}) {
  const { history, week, rosterId, budget, spent, mode, reverseOrder } = args;
  const current = history.get(week) ?? [];
  const touched = new Set<string>();
  const claims = new Map<string, Claim>();
  const lastWin = new Map<number, number>([[rosterId, args.lastPriorityUsed]]);
  const alreadyClaimed = new Set<number>();
  let reserve = Infinity;
  let ownLaterClaim = false;
  for (const [when, transactions] of history) {
    // Preserve the actual transactions as well as simulated spending. Incoming
    // trades cannot fund a bid until the following week.
    if (budget !== null && when >= week) {
      let available = faabRemaining(budget, history, rosterId, when);
      for (const tx of transactions) {
        if (tx.status !== "complete") continue;
        if (tx.type === "waiver" && tx.roster_ids?.includes(rosterId)) available -= tx.settings?.waiver_bid ?? budget;
        for (const transfer of tx.waiver_budget ?? []) {
          if (transfer.sender === rosterId) available -= transfer.amount ?? budget;
        }
      }
      reserve = Math.min(reserve, available - spent);
    }
    for (const tx of transactions) {
      if (tx.status !== "complete") continue;
      if (when === week) {
        for (const id of [...Object.keys(tx.adds ?? {}), ...Object.keys(tx.drops ?? {})]) touched.add(id);
      }
      if (tx.type !== "waiver") continue;
      if (mode === "faab" && tx.roster_ids?.includes(rosterId) && tx.settings?.waiver_bid == null) {
        reserve = 0;
      }
      for (const id of tx.roster_ids ?? []) {
        if (when < week) lastWin.set(id, Math.max(when, lastWin.get(id) ?? 0));
        else if (when === week) alreadyClaimed.add(id);
        else if (id === rosterId) ownLaterClaim = true;
      }
    }
  }
  const budgetLeft = budget === null ? null : faabRemaining(budget, history, rosterId, week) - spent;
  for (const tx of current) {
    if (tx.status !== "complete" || tx.type !== "waiver") continue;
    for (const [id, winner] of Object.entries(tx.adds ?? {})) {
      if (winner === rosterId || !tx.roster_ids?.includes(winner)) continue;
      if (current.some((other) => other.status === "complete" && (other.drops?.[id] || (other !== tx && other.adds?.[id])))) continue;
      if (mode === "faab") {
        const bid = tx.settings?.waiver_bid;
        if (bid != null && Number.isInteger(bid) && bid >= 0 && budgetLeft !== null && bid + 1 <= Math.min(reserve, budgetLeft)) {
          claims.set(id, { bid, budgetLeft, priority: null });
        }
        continue;
      }
      // Within a week processing order can be ambiguous. Require precedence
      // before the first claim and keep the team's real priority wins feasible.
      if (alreadyClaimed.has(rosterId)) continue;
      if (mode === "rolling" && !ownLaterClaim && (lastWin.get(winner) ?? 0) > (lastWin.get(rosterId) ?? 0)) {
        claims.set(id, { bid: null, budgetLeft: null, priority: mode });
      }
      if (mode === "reverse_standings" && reverseOrder.includes(rosterId) && reverseOrder.indexOf(winner) > reverseOrder.indexOf(rosterId)) {
        claims.set(id, { bid: null, budgetLeft: null, priority: mode });
      }
    }
  }
  return { touched, claims };
}
