import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { League } from "./dashboard-types";
import { PowerRankings } from "./PowerRankings";

vi.mock("@/components/ui/card", () => ({ Card: "div" }));
vi.mock("./league-team-card", () => ({ positionLabel: (position: string) => position }));

it.each([
  { defense: -1, expected: "98.78" },
  { defense: -0.32, expected: "99.46" },
])("shows the ranked weekly total when defense scores $defense", ({ defense, expected }) => {
  // Negative defense counts toward the incoming rank but contributes zero to the stack.
  const league = {
    name: "Fixture",
    seasonLongFormat: { isDynasty: false },
    rankingPositions: ["DEF"],
    powerRankingsWeek: [19.46, 19.78].map((QB, index) => ({
      rosterId: index + 1, rank: index + 1, teamName: `Team ${index + 1}`, isUser: index === 1,
      record: { wins: 0, losses: 0, ties: 0 }, futurePickValue: 0,
      totalValue: Number((QB + 80 + index * defense).toFixed(2)),
      positionValues: { QB, RB: 30, WR: 30, TE: 10, FLEX: 10, K: 0, DEF: index * defense },
    })).reverse(),
  } as League;
  const html = renderToStaticMarkup(createElement(PowerRankings, { league, onOpenLeagueTeam: vi.fn() }));
  expect(Array.from(html.matchAll(/power-stack-total">([^<]+)/g), (match) => match[1])).toEqual(["99.46", expected]);
  expect(html).toContain(`aria-label="2. Team 2, ${expected}. Open team card"`);
  expect(html).toContain("Your power rank</span><strong>#2</strong>");
});
