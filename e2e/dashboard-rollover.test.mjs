// Run against a local build without Supabase configuration:
// E2E_BASE_URL=http://localhost:5173 node --test e2e/dashboard-rollover.test.mjs
import assert from "node:assert/strict";
import { it } from "node:test";
import { chromium } from "playwright-core";

const base = process.env.E2E_BASE_URL;
const bootstrap = "meta,team,players,league";
const [a, b, c] = [1, 2, 3].map(day => new Date(Date.UTC(2026, 10, day)).toISOString());

it("recovers two rollovers and ignores a late conflict from the previous snapshot", { skip: !base }, async (t) => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || undefined,
    args: process.env.E2E_NO_SANDBOX ? ["--no-sandbox"] : [],
  });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const calls = [];
  const release = Promise.withResolvers();
  const labels = new Map([[a, "A"], [b, "B"], [c, "C"]]);
  t.after(() => release.resolve());
  let snapshotVersion = a;
  await page.route(base + "/api/**", async (route) => {
    const { pathname, searchParams: params } = new URL(route.request().url());
    if (pathname !== "/api/dashboard/section") return route.fulfill({ json: { runs: [], drafts: [], items: [] } });
    const single = params.get("section");
    const names = params.get("sections")?.split(",") ?? [single];
    const pin = params.get("v");
    calls.push([names.join(","), pin, params.get("fresh")]);
    if (single === "analytics" && pin === b) {
      await release.promise;
      return route.fulfill({ status: 409 });
    }
    if (single === "trade" && pin === a) snapshotVersion = b;
    if (single === "trade-waiver" && pin === b) snapshotVersion = c;
    if (single && pin !== snapshotVersion) return route.fulfill({ status: 409 });
    const league = {
      id: "1", name: "League " + labels.get(snapshotVersion), teamName: "Home", rosterId: 1,
      rankingPositions: [], seasonLongFormat: { key: "ppr", numTeams: 10 }, rosteredPlayerIds: [], tradeValuation: {},
    };
    const meta = { asOf: snapshotVersion, week: 8, sourceErrors: [], status: "ok", season: 2026, leagues: [league] };
    const sections = Object.fromEntries(names.map(section => [section, {
      section, snapshotVersion, data: section === "meta" ? meta : { leagues: [] },
    }]));
    return route.fulfill({ json: single ? sections[single] : { snapshotVersion, sections } });
  });

  const players = page.getByRole("button", { name: "Players", exact: true });
  await page.goto(base + "/?tab=team");
  await page.locator("option", { hasText: "League B" }).waitFor({ state: "attached" });
  const stale = page.waitForRequest(request => request.url().includes("section=analytics"));
  await players.click();
  await stale;
  await page.getByRole("button", { name: "League", exact: true }).click();
  await page.getByRole("tab", { name: "Trade" }).click();
  await page.locator("option", { hasText: "League C" }).waitFor({ state: "attached", timeout: 5000 });
  assert.equal(new URL(page.url()).searchParams.get("tab"), "trade");

  const late = page.waitForResponse(response => response.url().includes("section=analytics") && response.status() === 409);
  release.resolve();
  await late;
  const current = page.waitForResponse(response => response.url().includes("section=analytics") && response.ok());
  await players.click();
  await current;
  assert.deepEqual(calls, [
    [bootstrap, null, null],
    ["trade", a, null],
    [bootstrap + ",trade", null, "true"],
    ["analytics", b, null],
    ["trade-waiver", b, null],
    [bootstrap + ",trade,trade-waiver", null, "true"],
    ["analytics", c, null],
  ]);
});
