import { describe, expect, it } from "vitest";
import {
  decodeTradeDraft,
  encodeTradeDraft,
  isEmptyTradeDraft,
  openingTradeDraft,
  pruneTradeDraft,
  readTradeDraft,
  tradeDraftStorageKey,
  tradeReadinessHint,
  writeTradeDraft,
  type TradeDraftStorage,
} from "./trade-draft";

function memoryStorage(): TradeDraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: (key) => { data.delete(key); },
  };
}

describe("tradeDraftStorageKey", () => {
  it("separates viewers, connected accounts and leagues", () => {
    const keys = new Set([
      tradeDraftStorageKey(["user-a", "acct-1"], "league-1"),
      tradeDraftStorageKey(["user-b", "acct-1"], "league-1"),
      tradeDraftStorageKey(["user-a", "acct-2"], "league-1"),
      tradeDraftStorageKey(["user-a", "acct-1"], "league-2"),
    ]);
    expect(keys.size).toBe(4);
  });

  it("keeps a colon inside one part from colliding with another key", () => {
    expect(tradeDraftStorageKey(["a:b", "c"], "d")).not.toBe(tradeDraftStorageKey(["a", "b:c"], "d"));
  });
});

describe("decodeTradeDraft", () => {
  it("round-trips an encoded draft", () => {
    const draft = { partnerRosterId: 4, giveIds: ["a", "pick:2027:1:3"], getIds: ["b"] };
    expect(decodeTradeDraft(encodeTradeDraft(draft))).toEqual(draft);
  });

  it("returns an empty draft for missing or malformed input", () => {
    const empty = { partnerRosterId: null, giveIds: [], getIds: [] };
    expect(decodeTradeDraft(null)).toEqual(empty);
    expect(decodeTradeDraft("")).toEqual(empty);
    expect(decodeTradeDraft("{not json")).toEqual(empty);
    expect(decodeTradeDraft("[1,2]")).toEqual(empty);
    expect(decodeTradeDraft("null")).toEqual(empty);
  });

  it("keeps only well-formed fields", () => {
    expect(decodeTradeDraft(JSON.stringify({ partnerRosterId: "4", giveIds: ["a", 7, "", "a"], getIds: "b" })))
      .toEqual({ partnerRosterId: null, giveIds: ["a"], getIds: [] });
    expect(decodeTradeDraft(JSON.stringify({ partnerRosterId: 2.5, giveIds: [], getIds: ["b"] })))
      .toEqual({ partnerRosterId: null, giveIds: [], getIds: ["b"] });
  });

  it("never puts one asset on both sides", () => {
    expect(decodeTradeDraft(JSON.stringify({ partnerRosterId: 1, giveIds: ["a"], getIds: ["a", "b"] })))
      .toEqual({ partnerRosterId: 1, giveIds: ["a"], getIds: ["b"] });
  });
});

describe("pruneTradeDraft", () => {
  const league = { partnerRosterIds: new Set([2, 3]), assetIds: new Set(["a", "b", "c"]) };

  it("drops asset ids the league no longer has", () => {
    expect(pruneTradeDraft({ partnerRosterId: 2, giveIds: ["a", "gone"], getIds: ["gone-too", "b"] }, league))
      .toEqual({ partnerRosterId: 2, giveIds: ["a"], getIds: ["b"] });
  });

  it("drops a partner that left the league, with the players asked from them", () => {
    expect(pruneTradeDraft({ partnerRosterId: 9, giveIds: ["a"], getIds: ["b"] }, league))
      .toEqual({ partnerRosterId: null, giveIds: ["a"], getIds: [] });
  });

  it("keeps a market trade that has no partner", () => {
    expect(pruneTradeDraft({ partnerRosterId: null, giveIds: ["a"], getIds: ["c"] }, league))
      .toEqual({ partnerRosterId: null, giveIds: ["a"], getIds: ["c"] });
  });
});

describe("openingTradeDraft", () => {
  const stored = { partnerRosterId: 2, giveIds: ["a"], getIds: ["b"] };

  it("opens the stored trade when the URL names no partner or the same one", () => {
    expect(openingTradeDraft(stored, null)).toEqual(stored);
    expect(openingTradeDraft(stored, 2)).toEqual(stored);
  });

  it("lets a linked partner win and clears what was asked from the old one", () => {
    expect(openingTradeDraft(stored, 5)).toEqual({ partnerRosterId: 5, giveIds: ["a"], getIds: [] });
  });
});

describe("readTradeDraft and writeTradeDraft", () => {
  it("stores a draft and reads it back", () => {
    const storage = memoryStorage();
    const draft = { partnerRosterId: 3, giveIds: ["a"], getIds: ["b"] };
    writeTradeDraft(storage, "key", draft);
    expect(readTradeDraft(storage, "key")).toEqual(draft);
    expect(readTradeDraft(storage, "other")).toEqual({ partnerRosterId: null, giveIds: [], getIds: [] });
  });

  it("removes the entry once the trade is empty", () => {
    const storage = memoryStorage();
    writeTradeDraft(storage, "key", { partnerRosterId: 3, giveIds: [], getIds: [] });
    expect(storage.data.has("key")).toBe(true);
    writeTradeDraft(storage, "key", { partnerRosterId: null, giveIds: [], getIds: [] });
    expect(storage.data.has("key")).toBe(false);
  });

  it("survives storage that is missing or throws", () => {
    const broken: TradeDraftStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("quota"); },
      removeItem: () => { throw new Error("denied"); },
    };
    const draft = { partnerRosterId: 3, giveIds: ["a"], getIds: [] };
    expect(() => writeTradeDraft(broken, "key", draft)).not.toThrow();
    expect(readTradeDraft(broken, "key")).toEqual({ partnerRosterId: null, giveIds: [], getIds: [] });
    expect(() => writeTradeDraft(null, "key", draft)).not.toThrow();
    expect(isEmptyTradeDraft(readTradeDraft(null, "key"))).toBe(true);
  });
});

describe("tradeReadinessHint", () => {
  it("asks for a partner first in League mode, then for an asset", () => {
    expect(tradeReadinessHint("league", { hasPartner: false, giveCount: 2, getCount: 0 })).toBe("Pick a trade partner to analyze a trade.");
    expect(tradeReadinessHint("league", { hasPartner: true, giveCount: 0, getCount: 0 })).toBe("Select at least one player or pick from either roster.");
    expect(tradeReadinessHint("league", { hasPartner: true, giveCount: 1, getCount: 0 })).toBeNull();
  });

  it("names the empty side in Market mode", () => {
    expect(tradeReadinessHint("market", { hasPartner: false, giveCount: 0, getCount: 0 })).toBe("Add at least one player or pick to each side.");
    expect(tradeReadinessHint("market", { hasPartner: false, giveCount: 0, getCount: 1 })).toBe("Add a player or pick to the side you give.");
    expect(tradeReadinessHint("market", { hasPartner: false, giveCount: 1, getCount: 0 })).toBe("Add a player or pick to the side you get.");
    expect(tradeReadinessHint("market", { hasPartner: false, giveCount: 1, getCount: 1 })).toBeNull();
  });
});
