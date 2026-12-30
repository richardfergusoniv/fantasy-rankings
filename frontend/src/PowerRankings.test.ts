import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { League } from "./dashboard-types";
import { PowerRankings } from "./PowerRankings";

vi.mock("@/components/ui/card", () => ({ Card: "div" }));
vi.mock("./league-team-card", () => ({ positionLabel: (position: string) => position }));

it("ranks teams and the user's summary by the displayed weekly totals", () => {
  // Negative defense counts toward the incoming rank but contributes zero to the stack.
  const league = {
    name: "Fixture",
    seasonLongFormat: { isDynasty: false },
    rankingPositions: ["DEF"],
    powerRankingsWeek: [19.46, 19.78].map((QB, index) => ({
      rosterId: index + 1, rank: index + 1, teamName: `Team ${index + 1}`, isUser: index === 1,
      record: { wins: 0, losses: 0, ties: 0 }, futurePickValue: 0,
      totalValue: QB + 80 - index,
      positionValues: { QB, RB: 30, WR: 30, TE: 10, FLEX: 10, K: 0, DEF: -index },
    })),
  } as League;
  const html = renderToStaticMarkup(createElement(PowerRankings, { league, onOpenLeagueTeam: vi.fn() }));
  expect(Array.from(html.matchAll(/power-stack-total">([^<]+)/g), (match) => match[1])).toEqual(["99.78", "99.46"]);
  expect(html).toContain('aria-label="1. Team 2, 99.78. Open team card"');
  expect(html).toContain("Your power rank</span><strong>#1</strong>");
});
