import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ARTICLE_FEED_SOURCES,
  articleExternalId,
  articleHeadlineDedupeKey,
  assignArticleScope,
  buildArticleNewsDrafts,
  canonicalArticleUrl,
  detectArticleTeam,
  decodeXmlEntities,
  detectPffPremiumFromHtml,
  filterArticleHeadline,
  isPublishedWithinWindow,
  matchArticlePlayers,
  normalizeHeadlineKey,
  parseFeedXml,
  passesHeadlineNoiseFilter,
  passesSourceAllowlist,
  prunePffPremiumCache,
  stripHtml,
  truncateSummary,
  type ArticleFeedSource,
  type ArticleFeedsCachePayload,
} from "./article-feeds.js";
import {
  detectFantasyLifePremiumFromHtml,
  extractArticlePublishedAtFromHtml,
  footballguysTeamHintFromTitle,
  parse247BrownsListingHtml,
  parseEspnNflNewsJson,
  parseFantasyLifeNewsSitemap,
  parseFootballguysNewsHtml,
  parseFootballguysEtTimestamp,
  parseSiOnsiNewsSitemap,
  parseWpRestDateGmt,
  parseWpRestPostsJson,
  SI_ONSI_TEAM_SLUG_TO_CODE,
  siOnsiTeamFromUrl,
} from "./article-feed-parsers.js";
import {
  buildPlayerNewsNameIndex,
  type PlayerNewsNameIndexEntry,
} from "./player-news-shared.js";
import { buildXNewsMentionNeedles } from "./x-news-mentions.js";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "article-feeds");
function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), "utf8");
}

const fantasyPros: ArticleFeedSource = ARTICLE_FEED_SOURCES.find((s) => s.name === "FantasyPros")!;
const pff: ArticleFeedSource = ARTICLE_FEED_SOURCES.find((s) => s.name === "PFF")!;
const phillyVoice: ArticleFeedSource = ARTICLE_FEED_SOURCES.find((s) => s.name === "PhillyVoice")!;

function roster(entries: PlayerNewsNameIndexEntry[]) {
  const index = buildPlayerNewsNameIndex(entries);
  const needles = buildXNewsMentionNeedles(entries, index);
  return { index, needles };
}

describe("headline noise filter", () => {
  it("drops other sports, betting, how-to-watch, galleries, mocks, quizzes, merch, hot takes", () => {
    expect(passesHeadlineNoiseFilter({ title: "NBA DFS slate", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "Best bets for Sunday", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "How to watch the Chiefs", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "Photo gallery: Week 8", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "Seven-round mock draft", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "Fantasy quiz: name that WR", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "New merch drop for fans", url: "https://x.com/a" }).pass).toBe(false);
    expect(passesHeadlineNoiseFilter({ title: "Skip Bayless reacts", url: "https://x.com/a" }).pass).toBe(false);
  });

  it("drops polls and 'would you rather' bait even with a player name", () => {
    expect(
      passesHeadlineNoiseFilter({ title: "Would you rather have Jefferson or Chase?", url: "https://x.com/a" }).pass,
    ).toBe(false);
    expect(
      passesHeadlineNoiseFilter({ title: "Poll: which player do you start in Week 10?", url: "https://x.com/a" }).pass,
    ).toBe(false);
    expect(
      passesHeadlineNoiseFilter({ title: "Who you got: Bijan or Gibbs?", url: "https://x.com/a" }).pass,
    ).toBe(false);
  });

  it("keeps analyst predictions, grades, projections, and recommendations", () => {
    const keep = [
      "Week 10 stat predictions for every fantasy-relevant player",
      "PFF grades: top-10 wide receivers after Week 9",
      "Updated rest-of-season projections for the Lions backfield",
      "Analyst recommendations: buy low on Puka Nacua",
      "Stock up, stock down after Sunday's film review",
    ];
    for (const title of keep) {
      expect(passesHeadlineNoiseFilter({ title, url: "https://x.com/a" }).pass, title).toBe(true);
    }
  });

  it("keeps fantasy-relevant NFL headlines", () => {
    expect(
      passesHeadlineNoiseFilter({
        title: "Justin Jefferson returns to practice",
        url: "https://www.fantasypros.com/nfl/news/jefferson",
      }).pass,
    ).toBe(true);
  });
});

describe("filterArticleHeadline", () => {
  it("requires NFL category for FantasyPros", () => {
    const without = filterArticleHeadline(
      fantasyPros,
      {
        title: "Justin Jefferson injury update",
        url: "https://www.fantasypros.com/dfs/news/x",
        categories: ["DFS"],
      },
      true,
    );
    expect(without.pass).toBe(false);
    expect(without.reason).toBe("allowlist");

    const withNfl = filterArticleHeadline(
      fantasyPros,
      {
        title: "Justin Jefferson injury update",
        url: "https://www.fantasypros.com/nfl/news/x",
        categories: ["NFL"],
      },
      true,
    );
    expect(withNfl.pass).toBe(true);
  });

  it("keeps PhillyVoice Eagles/NFL items and drops Sixers from the sports fixture", () => {
    expect(phillyVoice).toBeDefined();
    expect(phillyVoice.teamHint).toBe("PHI");
    expect(phillyVoice.allowlist).toEqual({ kind: "category", values: ["Eagles", "NFL"] });

    const items = parseFeedXml(fixture("phillyvoice-sports.xml"));
    expect(items).toHaveLength(2);

    const kept = items.filter((item) =>
      passesSourceAllowlist(phillyVoice, {
        title: item.title,
        url: item.url,
        summary: item.summary,
        categories: item.categories,
      }),
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]!.title).toMatch(/snap count analysis/i);
    expect(kept[0]!.categories.map((c) => c.toLowerCase())).toEqual(
      expect.arrayContaining(["eagles", "nfl"]),
    );

    const sixers = items.find((item) => /sixers/i.test(item.title))!;
    expect(sixers).toBeDefined();
    expect(
      passesSourceAllowlist(phillyVoice, {
        title: sixers.title,
        url: sixers.url,
        summary: sixers.summary,
        categories: sixers.categories,
      }),
    ).toBe(false);

    // Jimmy Kempski snap-count posts must clear the full headline filter (roster "snaps").
    const snap = filterArticleHeadline(
      phillyVoice,
      {
        title: kept[0]!.title,
        url: kept[0]!.url,
        summary: kept[0]!.summary,
        categories: kept[0]!.categories,
      },
      false,
    );
    expect(snap.pass).toBe(true);
  });

  it("requires a player mention or roster-action term", () => {
    const drop = filterArticleHeadline(
      fantasyPros,
      {
        title: "Week 9 NFL schedule preview",
        url: "https://www.fantasypros.com/nfl/schedule-preview",
        categories: ["NFL"],
      },
      false,
    );
    expect(drop.pass).toBe(false);
    expect(drop.reason).toBe("no_player_or_roster");

    const keep = filterArticleHeadline(
      fantasyPros,
      {
        title: "Waiver wire adds for Week 9",
        url: "https://www.fantasypros.com/nfl/waiver",
        categories: ["NFL"],
      },
      false,
    );
    expect(keep.pass).toBe(true);
  });

  it("keeps PFF NFL / Fantasy / Team & Player News categories", () => {
    expect(
      filterArticleHeadline(
        pff,
        {
          title: "Christian McCaffrey usage report",
          url: "https://www.pff.com/news/nfl-mccaffrey",
          categories: ["NFL"],
        },
        true,
      ).pass,
    ).toBe(true);
    expect(
      filterArticleHeadline(
        pff,
        {
          title: "College prospect watch",
          url: "https://www.pff.com/news/cfb",
          categories: ["College"],
        },
        true,
      ).pass,
    ).toBe(false);
  });
});

describe("canonical URL dedupe", () => {
  it("strips tracking params and normalizes host/trailing slash", () => {
    expect(
      canonicalArticleUrl(
        "https://WWW.FantasyPros.com/nfl/news/jefferson/?utm_source=twitter&utm_medium=social&fbclid=abc#section",
      ),
    ).toBe("https://www.fantasypros.com/nfl/news/jefferson");
  });

  it("normalizes headlines for 24h dedupe", () => {
    expect(normalizeHeadlineKey("Justin Jefferson: Injury Update!")).toBe(
      normalizeHeadlineKey("justin jefferson injury update"),
    );
  });
});

describe("surname false positives", () => {
  const entries: PlayerNewsNameIndexEntry[] = [
    { playerId: "allen-buf", player: "Josh Allen", team: "BUF", firstName: "Josh", lastName: "Allen" },
    { playerId: "allen-lac", player: "Keenan Allen", team: "LAC", firstName: "Keenan", lastName: "Allen" },
    { playerId: "allen-gb", player: "Jordan Allen", team: "GB", firstName: "Jordan", lastName: "Allen" },
    { playerId: "williams-chi", player: "Caleb Williams", team: "CHI", firstName: "Caleb", lastName: "Williams" },
    { playerId: "williams-gb", player: "Jameson Williams", team: "DET", firstName: "Jameson", lastName: "Williams" },
    { playerId: "brown-phi", player: "A.J. Brown", team: "PHI", firstName: "A.J.", lastName: "Brown" },
    { playerId: "brown-kc", player: "Noah Brown", team: "WAS", firstName: "Noah", lastName: "Brown" },
    { playerId: "jones-gb", player: "Aaron Jones", team: "MIN", firstName: "Aaron", lastName: "Jones" },
    { playerId: "jones-nyj", player: "Tony Jones", team: "ARI", firstName: "Tony", lastName: "Jones" },
    { playerId: "smith-phi", player: "DeVonta Smith", team: "PHI", firstName: "DeVonta", lastName: "Smith" },
    { playerId: "smith-kc", player: "JuJu Smith-Schuster", team: "KC", firstName: "JuJu", lastName: "Smith-Schuster" },
    { playerId: "unique-gb", player: "Romeo Doubs", team: "GB", firstName: "Romeo", lastName: "Doubs" },
  ];
  const { index, needles } = roster(entries);

  it("does not match bare Allen/Williams/Brown/Jones/Smith without team", () => {
    for (const surname of ["Allen", "Williams", "Brown", "Jones", "Smith"]) {
      const hits = matchArticlePlayers(`${surname} is questionable for Sunday`, index, needles, null);
      expect(hits, surname).toEqual([]);
    }
  });

  it("matches full first+last names", () => {
    expect(matchArticlePlayers("Josh Allen leads Bills", index, needles, null)).toEqual(["allen-buf"]);
    expect(matchArticlePlayers("A.J. Brown returns", index, needles, null)).toEqual(["brown-phi"]);
    expect(matchArticlePlayers("DeVonta Smith targeted", index, needles, null)).toEqual(["smith-phi"]);
  });

  it("allows last-name-only when team matches and surname is unique on that team", () => {
    expect(matchArticlePlayers("Doubs limited in practice", index, needles, "GB")).toEqual(["unique-gb"]);
  });

  it("does not match a surname used as an ordinary word", () => {
    const entries = [
      { playerId: "likely", player: "Isaiah Likely", team: "BAL", firstName: "Isaiah", lastName: "Likely" },
      { playerId: "young", player: "Bryce Young", team: "CAR", firstName: "Bryce", lastName: "Young" },
      { playerId: "doubs", player: "Romeo Doubs", team: "GB", firstName: "Romeo", lastName: "Doubs" },
    ];
    const wordIndex = buildPlayerNewsNameIndex(entries);
    const wordNeedles = buildXNewsMentionNeedles(entries, wordIndex);
    expect(matchArticlePlayers("Ravens likely to rest starters in Week 18", wordIndex, wordNeedles, "BAL")).toEqual([]);
    expect(matchArticlePlayers("Ravens Likely To Rest Starters", wordIndex, wordNeedles, "BAL")).toEqual([]);
    expect(matchArticlePlayers("Panthers' young secondary is growing up", wordIndex, wordNeedles, "CAR")).toEqual([]);
    expect(matchArticlePlayers("who doubs the Packers now", wordIndex, wordNeedles, "GB")).toEqual([]);
    // Full names and capitalised distinctive surnames still attach.
    expect(matchArticlePlayers("Isaiah Likely limited in practice", wordIndex, wordNeedles, "BAL")).toEqual(["likely"]);
    expect(matchArticlePlayers("Packers: Doubs' role grows", wordIndex, wordNeedles, "GB")).toEqual(["doubs"]);
  });

  it("does not read team nicknames out of unrelated URL slug words", () => {
    expect(detectArticleTeam("A.J. Brown status update ahead of Eagles game", {
      url: "https://www.espn.com/nfl/story/_/id/3/aj-brown-status-update",
    })).toBe("PHI");
    expect(detectArticleTeam("Njoku injury update", {
      url: "https://www.espn.com/nfl/story/_/id/3/bill-simmons-on-njoku",
    })).toBeNull();
    expect(detectArticleTeam("Jordan Love leads comeback", {
      teamHint: "GB",
      url: "https://www.acmepackingcompany.com/2026/12/20/qb-deal-worth-millions",
    })).toBe("GB");
  });

  it("does not attach a different Allen via team hint when Josh Allen is named", () => {
    // Packers blog teamHint=GB must not also attach a GB Allen when the article is about Josh Allen.
    const hits = matchArticlePlayers("Josh Allen torches the Packers secondary", index, needles, "GB");
    expect(hits).toEqual(["allen-buf"]);
  });
});

describe("scope assignment", () => {
  it("fans out to matched players under the cap", () => {
    const assignment = assignArticleScope({
      text: "Justin Jefferson and CeeDee Lamb",
      matchedPlayerIds: ["a", "b"],
      team: null,
      fantasyRelevant: true,
    });
    expect(assignment).toEqual({ scope: "player", playerIds: ["a", "b"] });
  });

  it("stores one league row when over the attach cap", () => {
    const ids = Array.from({ length: 7 }, (_, i) => `p${i}`);
    const assignment = assignArticleScope({
      text: "Rankings roundup",
      matchedPlayerIds: ids,
      team: "MIN",
      fantasyRelevant: true,
    });
    expect(assignment).toEqual({ scope: "league" });
  });

  it("uses team scope when only a team is known", () => {
    expect(
      assignArticleScope({
        text: "Chiefs depth chart update",
        matchedPlayerIds: [],
        team: "KC",
        fantasyRelevant: true,
      }),
    ).toEqual({ scope: "team", team: "KC" });
  });

  it("uses league scope for fantasy-relevant items with no player or team", () => {
    expect(
      assignArticleScope({
        text: "Waiver wire priorities",
        matchedPlayerIds: [],
        team: null,
        fantasyRelevant: true,
      }),
    ).toEqual({ scope: "league" });
  });

  it("raises the cap for practice / injury report style text", () => {
    const ids = Array.from({ length: 12 }, (_, i) => `p${i}`);
    const assignment = assignArticleScope({
      text: "Injury report: full participant list",
      matchedPlayerIds: ids,
      team: null,
      fantasyRelevant: true,
    });
    expect(assignment).toEqual({ scope: "player", playerIds: ids });
  });
});

describe("buildArticleNewsDrafts", () => {
  const source = fantasyPros;
  const item = {
    title: "Justin Jefferson returns",
    url: "https://www.fantasypros.com/nfl/news/jefferson",
    guid: "guid-1",
    publishedAt: new Date("2026-10-30T12:00:00Z"),
    summary: "Jefferson was a full participant.",
    categories: ["NFL"],
  };

  it("maps headline/summary/outlet onto shared news fields", () => {
    const drafts = buildArticleNewsDrafts({
      source,
      item,
      headline: item.title,
      summary: item.summary,
      assignment: { scope: "player", playerIds: ["4046"] },
      playerMeta: () => ({ player: "Justin Jefferson", team: "MIN" }),
    });
    expect(drafts).toHaveLength(1);
    const expectedExternalId = articleExternalId(
      "https://www.fantasypros.com/nfl/news/jefferson",
    );
    expect(drafts[0]).toMatchObject({
      source: "article",
      sourceLabel: "FantasyPros",
      change: "Justin Jefferson returns",
      roleContext: "Jefferson was a full participant.",
      sourceUrl: "https://www.fantasypros.com/nfl/news/jefferson",
      externalId: expectedExternalId,
      playerId: "4046",
      scope: "player",
      author: null,
    });
    // external_id must be non-null so team/league partial uniques apply.
    expect(drafts[0]!.externalId).toBeTruthy();
    expect(drafts[0]!.score).toBe(55);
  });

  it("downranks flagged sources below the ordinary article baseline", () => {
    const labs = ARTICLE_FEED_SOURCES.find((s) => s.name === "FantasyLabs")!;
    const drafts = buildArticleNewsDrafts({
      source: labs,
      item,
      headline: item.title,
      summary: item.summary,
      assignment: { scope: "league" },
      playerMeta: () => null,
    });
    expect(drafts[0]!.score).toBe(15);
    expect(drafts[0]!.score!).toBeLessThan(55);
  });

  it("uses a canonical-URL hash as external_id (ignores feed guid)", () => {
    const a = buildArticleNewsDrafts({
      source,
      item: { ...item, guid: "guid-a", url: "https://www.fantasypros.com/nfl/news/jefferson?utm_source=x" },
      headline: item.title,
      summary: item.summary,
      assignment: { scope: "league" },
      playerMeta: () => null,
    });
    const b = buildArticleNewsDrafts({
      source,
      item: { ...item, guid: "guid-b", url: "https://www.fantasypros.com/nfl/news/jefferson" },
      headline: item.title,
      summary: item.summary,
      assignment: { scope: "league" },
      playerMeta: () => null,
    });
    expect(a[0]!.externalId).toBe(b[0]!.externalId);
    expect(a[0]!.externalId).toBe(articleExternalId("https://www.fantasypros.com/nfl/news/jefferson"));
  });
});

describe("detectArticleTeam", () => {
  it("uses teamHint only when the text names no team", () => {
    expect(detectArticleTeam("random text", { teamHint: "TB" })).toBe("TB");
  });

  it("prefers a named team in the text over the feed teamHint", () => {
    expect(
      detectArticleTeam("Vikings place starter on IR", { teamHint: "GB" }),
    ).toBe("MIN");
  });

  it("detects a unique nickname", () => {
    expect(detectArticleTeam("The Chiefs activated their star")).toBe("KC");
  });

  it("does not treat ordinary words like was/no as team abbreviations", () => {
    expect(detectArticleTeam("Doubs was limited in practice for the Packers")).toBe("GB");
    expect(detectArticleTeam("There is no update on the Saints")).toBe("NO");
  });

  it("still matches uppercase bare team codes", () => {
    expect(detectArticleTeam("WAS places starter on IR")).toBe("WAS");
  });
});

describe("articleHeadlineDedupeKey", () => {
  it("scopes the same headline to different targets", () => {
    const headline = "Injury Update!";
    expect(articleHeadlineDedupeKey(headline, { scope: "player", playerId: "a" })).not.toBe(
      articleHeadlineDedupeKey(headline, { scope: "player", playerId: "b" }),
    );
    expect(articleHeadlineDedupeKey(headline, { scope: "team", team: "MIN" })).not.toBe(
      articleHeadlineDedupeKey(headline, { scope: "team", team: "GB" }),
    );
  });
});

describe("feed parsing", () => {
  it("parses RSS 2.0 items", () => {
    const xml = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item>
          <title>Justin Jefferson returns to practice</title>
          <link>https://www.fantasypros.com/nfl/news/jefferson?utm_source=rss</link>
          <guid>fp-1</guid>
          <pubDate>Thu, 30 Oct 2026 12:00:00 GMT</pubDate>
          <description><![CDATA[<p>Full participant Friday.</p>]]></description>
          <category>NFL</category>
        </item>
        <item>
          <title>NBA DFS: tonight</title>
          <link>https://www.fantasypros.com/nba/dfs</link>
          <guid>fp-2</guid>
          <description>Ignore</description>
          <category>NBA</category>
        </item>
      </channel></rss>`;
    const items = parseFeedXml(xml);
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      title: "Justin Jefferson returns to practice",
      guid: "fp-1",
      categories: ["NFL"],
    });
    expect(items[0]!.url).toBe("https://www.fantasypros.com/nfl/news/jefferson");
    expect(items[0]!.summary).toContain("Full participant");
    expect(items[0]!.publishedAt?.toISOString()).toBe("2026-10-30T12:00:00.000Z");
  });

  it("parses Atom entries", () => {
    const xml = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Packers depth chart update</title>
          <link href="https://www.acmepackingcompany.com/2026/10/30/depth-chart"/>
          <id>tag:acmepackingcompany.com,2026:1</id>
          <published>2026-10-30T15:00:00Z</published>
          <summary>Jordan Love remains the starter.</summary>
          <category term="NFL"/>
        </entry>
      </feed>`;
    const items = parseFeedXml(xml);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Packers depth chart update",
      url: "https://www.acmepackingcompany.com/2026/10/30/depth-chart",
      guid: "tag:acmepackingcompany.com,2026:1",
      categories: ["NFL"],
    });
    expect(items[0]!.summary).toContain("Jordan Love");
  });

  it("prefers Atom rel=alternate over an earlier rel=self link", () => {
    const xml = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Depth chart</title>
          <link rel="self" href="https://www.acmepackingcompany.com/rss/index.xml"/>
          <link rel="alternate" href="https://www.acmepackingcompany.com/2026/10/30/depth-chart"/>
          <id>tag:acmepackingcompany.com,2026:2</id>
          <updated>2026-10-30T15:00:00Z</updated>
          <summary>Love starts.</summary>
        </entry>
      </feed>`;
    const items = parseFeedXml(xml);
    expect(items[0]!.url).toBe("https://www.acmepackingcompany.com/2026/10/30/depth-chart");
  });

  it("decodes XML entities in Atom href values", () => {
    const xml = `<?xml version="1.0"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <entry>
          <title>Encoded link</title>
          <link rel="alternate" href="https://www.fantasypros.com/nfl/news/x?id=1&amp;src=rss"/>
          <id>tag:fp,2026:3</id>
          <updated>2026-10-30T15:00:00Z</updated>
          <summary>Body</summary>
        </entry>
      </feed>`;
    const items = parseFeedXml(xml);
    expect(items[0]!.url).toBe("https://www.fantasypros.com/nfl/news/x?id=1&src=rss");
  });

  it("drops non-HTTP(S) article links", () => {
    const xml = `<?xml version="1.0"?>
      <rss version="2.0"><channel>
        <item>
          <title>Bad link</title>
          <link>javascript:alert(1)</link>
          <guid>bad-1</guid>
          <description>Nope</description>
        </item>
      </channel></rss>`;
    expect(parseFeedXml(xml)).toHaveLength(0);
  });
});

describe("PFF premium detection", () => {
  it("flags JSON-LD isAccessibleForFree false", () => {
    const html = `<html><script type="application/ld+json">
      {"@type":"NewsArticle","isAccessibleForFree":"false","headline":"Premium grades"}
    </script></html>`;
    expect(detectPffPremiumFromHtml(html)).toBe(true);
  });

  it("flags PremiumArticlePaywall class", () => {
    expect(
      detectPffPremiumFromHtml('<div class="PremiumArticlePaywall">Subscribe</div>'),
    ).toBe(true);
  });

  it("allows free articles", () => {
    const html = `<html><script type="application/ld+json">
      {"@type":"NewsArticle","isAccessibleForFree":"True","headline":"Free grades"}
    </script><article>body</article></html>`;
    expect(detectPffPremiumFromHtml(html)).toBe(false);
  });
});

describe("stripHtml / decodeXmlEntities", () => {
  it("strips script blocks even with junk in the closing tag", () => {
    expect(stripHtml("safe<script>alert(1)</script >text")).toBe("safe text");
    expect(stripHtml("safe<script>alert(1)</script\t\n bar>text")).toBe("safe text");
  });

  it("strips entity-escaped markup from feed bodies", () => {
    expect(stripHtml('&lt;p&gt;Jordan Love was &lt;a href="https://x.y/z"&gt;limited&lt;/a&gt; on Wednesday.&lt;/p&gt;'))
      .toBe("Jordan Love was limited on Wednesday.");
    expect(stripHtml('&lt;figure&gt;&lt;img alt="Love" src="https://cdn.example/x.jpg" /&gt;&lt;/figure&gt;&lt;p&gt;Tom &amp;amp; Jerry&lt;/p&gt;'))
      .toBe("Tom & Jerry");
    expect(stripHtml("Packers &amp;amp; Bears")).toBe("Packers & Bears");
    expect(stripHtml("<![CDATA[<p>Tom &amp; Jerry</p>]]>")).toBe("Tom & Jerry");
    // Comparison text is not markup.
    expect(stripHtml("Targets &lt; 5 and snaps &gt; 40")).toBe("Targets < 5 and snaps > 40");
  });

  it("decodes entities in a single pass without double-unescaping", () => {
    expect(decodeXmlEntities("A &amp; B &lt;C&gt;")).toBe("A & B <C>");
    // &amp;#38; stays a single-pass decode of &amp; only (no second numeric pass)
    expect(decodeXmlEntities("&amp;#38;")).toBe("&#38;");
  });

  it("rejects out-of-range numeric entities instead of throwing", () => {
    expect(decodeXmlEntities("ok &#1114112; more")).toBe("ok  more");
    expect(decodeXmlEntities("ok &#x110000; more")).toBe("ok  more");
  });
});

describe("prunePffPremiumCache", () => {
  it("keeps only the newest insertion-order keys up to the cap", () => {
    const cache: ArticleFeedsCachePayload = { feeds: {}, pffPremium: {} };
    for (let i = 0; i < 5; i += 1) cache.pffPremium[`k${i}`] = i % 2 === 0;
    prunePffPremiumCache(cache, 3);
    expect(Object.keys(cache.pffPremium)).toEqual(["k2", "k3", "k4"]);
  });
});

describe("truncateSummary", () => {
  it("caps at 280 characters", () => {
    const long = "word ".repeat(100);
    expect(truncateSummary(long).length).toBeLessThanOrEqual(280);
  });
});

describe("feed list decisions", () => {
  it("includes gap sources and keeps paywalled / Google News out", () => {
    const names = ARTICLE_FEED_SOURCES.map((s) => s.name);
    expect(names).toContain("ProFootballTalk");
    expect(names).toContain("PFF");
    expect(names).toContain("PhillyVoice");
    expect(names).toContain("Denver Post");
    expect(names).toContain("Sun Sentinel");
    expect(names).toContain("SI OnSI");
    expect(names).toContain("ESPN");
    expect(names).toContain("Fantasy Life");
    expect(names).toContain("247Sports Browns");
    expect(names).toContain("Footballguys");
    expect(names.some((n) => /athletic/i.test(n))).toBe(false);
    expect(names.some((n) => /fantasy points/i.test(n))).toBe(false);
    expect(ARTICLE_FEED_SOURCES.some((s) => /rotowire\.com\/rss\/news\.php/.test(s.feedUrl))).toBe(false);
    expect(ARTICLE_FEED_SOURCES.some((s) => /news\.google\.com/.test(s.feedUrl))).toBe(false);
    expect(ARTICLE_FEED_SOURCES.some((s) => /footballguys\.com\/articles/.test(s.feedUrl))).toBe(false);
    const usa = ARTICLE_FEED_SOURCES.find((s) => s.name === "USA Today team wires");
    const pewter = ARTICLE_FEED_SOURCES.find((s) => s.name === "Pewter Report");
    expect(usa?.disabled).toBe(true);
    expect(pewter?.disabled).toBe(true);
  });
});

describe("published_at window", () => {
  const now = new Date("2026-10-30T20:00:00Z");

  it("keeps items within ~48h and drops older / missing / far-future", () => {
    expect(isPublishedWithinWindow(new Date("2026-10-30T12:00:00Z"), now)).toBe(true);
    expect(isPublishedWithinWindow(new Date("2026-10-28T20:00:00Z"), now)).toBe(true);
    expect(isPublishedWithinWindow(new Date("2026-10-28T19:59:59Z"), now)).toBe(false);
    expect(isPublishedWithinWindow(null, now)).toBe(false);
    expect(isPublishedWithinWindow(new Date("2026-10-30T22:00:00Z"), now)).toBe(false);
  });

  it("preserves bare numeric URL hashes for Footballguys anchors", () => {
    expect(canonicalArticleUrl("https://www.footballguys.com/news#1378282")).toBe(
      "https://www.footballguys.com/news#1378282",
    );
    expect(
      canonicalArticleUrl("https://www.fantasypros.com/nfl/news/x#section"),
    ).toBe("https://www.fantasypros.com/nfl/news/x");
  });
});

describe("gap source parsers (fixtures)", () => {
  it("parses Denver Post / Sun Sentinel WP REST JSON with naive date_gmt as UTC", () => {
    const denver = parseWpRestPostsJson(fixture("denver-post-wp.json"));
    expect(denver.length).toBeGreaterThan(0);
    expect(denver[0]!.title.length).toBeGreaterThan(5);
    expect(denver[0]!.url).toMatch(/^https:\/\/www\.denverpost\.com\//);
    expect(denver[0]!.publishedAt).toBeInstanceOf(Date);
    expect(parseWpRestDateGmt("2026-10-30T21:11:56")?.toISOString()).toBe("2026-10-30T21:11:56.000Z");

    const sun = parseWpRestPostsJson(fixture("sun-sentinel-wp.json"));
    expect(sun.length).toBeGreaterThan(0);
    expect(sun[0]!.url).toMatch(/sun-sentinel\.com/);
  });

  it("parses SI OnSI news sitemap and maps team slugs", () => {
    const items = parseSiOnsiNewsSitemap(fixture("si-news-sitemap.xml"));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => /\/nfl\/[^/]+\/onsi\//i.test(i.url))).toBe(true);
    expect(items[0]!.title.length).toBeGreaterThan(5);
    expect(siOnsiTeamFromUrl("https://www.si.com/nfl/titans/onsi/foo")).toBe("TEN");
    expect(siOnsiTeamFromUrl("https://www.si.com/nfl/saints/onsi/foo")).toBe("NO");
    expect(siOnsiTeamFromUrl("https://www.si.com/nfl/draft/onsi/foo")).toBeNull();
    expect(Object.keys(SI_ONSI_TEAM_SLUG_TO_CODE)).toHaveLength(32);
  });

  it("parses ESPN JSON and drops Media + premium items", () => {
    const items = parseEspnNflNewsJson(fixture("espn-nfl-news.json"));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => !/espn-plus/i.test(i.url))).toBe(true);
    expect(items.every((i) => !/\/video\//i.test(i.url))).toBe(true);
    expect(items.some((i) => /espn\.com/i.test(i.url))).toBe(true);
  });

  it("parses Fantasy Life news sitemap and detects FL+ pages", () => {
    const items = parseFantasyLifeNewsSitemap(fixture("fantasylife-news-sitemap.xml"));
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.url.includes("/articles/"))).toBe(true);
    expect(detectFantasyLifePremiumFromHtml(fixture("fantasylife-free.html"))).toBe(false);
    expect(detectFantasyLifePremiumFromHtml(fixture("fantasylife-premium.html"))).toBe(true);
    expect(detectFantasyLifePremiumFromHtml(fixture("fantasylife-premium-escaped.html"))).toBe(true);
  });

  it("parses 247Sports Browns listing and article dates", () => {
    const listing = parse247BrownsListingHtml(fixture("browns-247-listing.html"));
    expect(listing.length).toBeGreaterThan(0);
    expect(listing[0]!.id).toMatch(/^\d+$/);
    expect(listing[0]!.url).toContain("/nfl/cleveland-browns/article/");
    expect(listing[0]!.title.length).toBeGreaterThan(10);
    const published = extractArticlePublishedAtFromHtml(fixture("browns-247-article.html"));
    expect(published?.toISOString()).toBe("2026-10-30T18:00:00.000Z");
  });

  it("parses Footballguys /news HTML with ET year inference and anchor URLs", () => {
    const now = new Date("2026-10-30T23:00:00Z");
    const items = parseFootballguysNewsHtml(fixture("footballguys-news.html"), now);
    expect(items.length).toBe(2);
    expect(items[0]!.url).toMatch(/^https:\/\/www\.footballguys\.com\/news#\d+$/);
    expect(items[0]!.guid).toMatch(/^footballguys:news:\d+$/);
    expect(items[0]!.title).toMatch(/\|/);
    expect(items[0]!.publishedAt).toBeInstanceOf(Date);
    expect(items.some((i) => /Footballguys view:/i.test(i.summary))).toBe(true);
    expect(footballguysTeamHintFromTitle("Seahawks | Zach Charbonnet limited")).toBe("SEA");

    const et = parseFootballguysEtTimestamp("Fri Oct 30, 07:16 PM", now);
    expect(et).toBeInstanceOf(Date);
    // 7:16 PM EDT = 23:16 UTC
    expect(et!.toISOString()).toBe("2026-10-30T23:16:00.000Z");

    // Fall-back morning: 12:30 AM on the first Sunday in November is still EDT
    // (transition is 02:00 EDT), so 12:30 AM → 04:30Z — not 05:30Z (EST).
    const fallBack = parseFootballguysEtTimestamp(
      "Sun Nov 1, 12:30 AM",
      new Date("2026-11-01T04:35:00Z"),
    );
    expect(fallBack?.toISOString()).toBe("2026-11-01T04:30:00.000Z");
  });
});
