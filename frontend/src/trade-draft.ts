/**
 * The trade being built in the Trade view: the chosen partner and the asset
 * ids on each side. It is kept in sessionStorage per viewer and league, so a
 * tab switch or a reload brings the same trade back.
 */
export type TradeDraft = {
  partnerRosterId: number | null;
  giveIds: string[];
  getIds: string[];
};

export const EMPTY_TRADE_DRAFT: TradeDraft = { partnerRosterId: null, giveIds: [], getIds: [] };

/** The two methods used here, so tests can pass a plain object. */
export type TradeDraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const STORAGE_PREFIX = "fantasy-trade-draft";

/** One draft per viewer (auth user plus connected account) and league. */
export function tradeDraftStorageKey(viewerScope: readonly [string, string], leagueId: string): string {
  return [STORAGE_PREFIX, ...viewerScope, leagueId].map(encodeURIComponent).join(":");
}

export function isEmptyTradeDraft(draft: TradeDraft): boolean {
  return draft.partnerRosterId === null && draft.giveIds.length === 0 && draft.getIds.length === 0;
}

function idList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id): id is string => typeof id === "string" && id.length > 0))];
}

/** Reads a stored draft. Anything malformed comes back as an empty draft. */
export function decodeTradeDraft(raw: string | null | undefined): TradeDraft {
  if (!raw) return { ...EMPTY_TRADE_DRAFT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_TRADE_DRAFT };
  }
  if (typeof parsed !== "object" || parsed === null) return { ...EMPTY_TRADE_DRAFT };
  const record = parsed as Record<string, unknown>;
  const partner = record.partnerRosterId;
  const giveIds = idList(record.giveIds);
  // An asset can sit on one side only; the give side wins a conflict.
  const getIds = idList(record.getIds).filter((id) => !giveIds.includes(id));
  return {
    partnerRosterId: typeof partner === "number" && Number.isInteger(partner) ? partner : null,
    giveIds,
    getIds,
  };
}

export function encodeTradeDraft(draft: TradeDraft): string {
  return JSON.stringify({ partnerRosterId: draft.partnerRosterId, giveIds: draft.giveIds, getIds: draft.getIds });
}

/**
 * Drops what the league no longer has: a partner that left (and the players
 * asked from them) and asset ids with no row in this league's values or picks.
 */
export function pruneTradeDraft(
  draft: TradeDraft,
  league: { partnerRosterIds: ReadonlySet<number>; assetIds: ReadonlySet<string> },
): TradeDraft {
  const partnerGone = draft.partnerRosterId !== null && !league.partnerRosterIds.has(draft.partnerRosterId);
  return {
    partnerRosterId: partnerGone ? null : draft.partnerRosterId,
    giveIds: draft.giveIds.filter((id) => league.assetIds.has(id)),
    getIds: partnerGone ? [] : draft.getIds.filter((id) => league.assetIds.has(id)),
  };
}

/**
 * The draft to open with. A partner in the URL (a link into the tool) wins over
 * the stored one, and the players asked from the stored partner do not carry over.
 */
export function openingTradeDraft(stored: TradeDraft, urlPartnerRosterId: number | null): TradeDraft {
  if (urlPartnerRosterId === null || urlPartnerRosterId === stored.partnerRosterId) return stored;
  return { partnerRosterId: urlPartnerRosterId, giveIds: stored.giveIds, getIds: [] };
}

/** Storage can be unavailable or full (private mode, quota); the trade then lasts only as long as the view. */
export function readTradeDraft(storage: TradeDraftStorage | null, key: string): TradeDraft {
  try {
    return decodeTradeDraft(storage?.getItem(key));
  } catch {
    return { ...EMPTY_TRADE_DRAFT };
  }
}

export function writeTradeDraft(storage: TradeDraftStorage | null, key: string, draft: TradeDraft): void {
  try {
    if (isEmptyTradeDraft(draft)) storage?.removeItem(key);
    else storage?.setItem(key, encodeTradeDraft(draft));
  } catch {
    // Nothing to do: the trade stays in memory.
  }
}

export function sessionTradeDraftStorage(): TradeDraftStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** What "Analyze trade" still needs, shown under the button while it is disabled; null once it is ready. */
export function tradeReadinessHint(
  mode: "league" | "market",
  state: { hasPartner: boolean; giveCount: number; getCount: number },
): string | null {
  if (mode === "league") {
    if (!state.hasPartner) return "Pick a trade partner to analyze a trade.";
    if (state.giveCount + state.getCount === 0) return "Select at least one player or pick from either roster.";
    return null;
  }
  if (state.giveCount === 0 && state.getCount === 0) return "Add at least one player or pick to each side.";
  if (state.giveCount === 0) return "Add a player or pick to the side you give.";
  if (state.getCount === 0) return "Add a player or pick to the side you get.";
  return null;
}
