import { describe, expect, it } from "vitest";
import type { Tab } from "../dashboard-types";
import { askContextForTab } from "./ask-context";

const TABS: Tab[] = ["team", "rankings", "waivers", "comparison", "trade", "power", "outcomes", "draft", "monitor", "team-stats", "analytics"];

describe("askContextForTab", () => {
  it("gives every tab a label and starter questions", () => {
    for (const tab of TABS) {
      const context = askContextForTab(tab);
      expect(context.label).not.toBe("");
      expect(context.suggestions.length).toBeGreaterThan(0);
    }
  });

  // The request carries the question, league and ranking window only, so a
  // starter must not point at something on screen the assistant cannot see.
  it("never suggests a question about the trade on screen", () => {
    for (const tab of TABS) {
      for (const suggestion of askContextForTab(tab).suggestions) {
        expect(suggestion).not.toMatch(/\bthis (trade|deal|offer)\b/i);
        expect(suggestion).not.toMatch(/\b(them|they) say yes\b/i);
        expect(suggestion).not.toMatch(/\bthis change\b/i);
      }
    }
  });

  it("keeps the Trade tab's starters about trading", () => {
    expect(askContextForTab("trade").suggestions.some((text) => /trade/i.test(text))).toBe(true);
  });
});
