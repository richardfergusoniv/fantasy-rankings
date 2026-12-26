import { describe, expect, it } from "vitest";
import { headlineNameTier, rankPlayerNewsByHeadline } from "./news-primary-rank";

const item = (change: string) => ({ change });
const headlines = (items: { change: string }[]) => items.map((entry) => entry.change);

describe("rankPlayerNewsByHeadline", () => {
  it("puts full-name headlines first, surname headlines next, mention-only last", () => {
    const ranked = rankPlayerNewsByHeadline(
      [
        item("Jaxon Smith-Njigba tops the Week 12 target leaders"),
        item("Allen throws for four touchdowns in win"),
        item("Josh Allen named AFC Offensive Player of the Week"),
      ],
      "Josh Allen",
    );
    expect(headlines(ranked)).toEqual([
      "Josh Allen named AFC Offensive Player of the Week",
      "Allen throws for four touchdowns in win",
      "Jaxon Smith-Njigba tops the Week 12 target leaders",
    ]);
  });

  it("keeps incoming order within each group and drops nothing", () => {
    const ranked = rankPlayerNewsByHeadline(
      [
        item("Bills lean on the run game"),
        item("Josh Allen questionable with an elbow issue"),
        item("Allen limited at practice"),
        item("Josh Allen throws two picks"),
        item("Bills defense forces three turnovers"),
        item("Allen cleared to play Sunday"),
      ],
      "Josh Allen",
    );
    expect(headlines(ranked)).toEqual([
      "Josh Allen questionable with an elbow issue",
      "Josh Allen throws two picks",
      "Allen limited at practice",
      "Allen cleared to play Sunday",
      "Bills lean on the run game",
      "Bills defense forces three turnovers",
    ]);
  });

  it("does not mutate the incoming array", () => {
    const items = [item("Bills win"), item("Josh Allen stars")];
    rankPlayerNewsByHeadline(items, "Josh Allen");
    expect(headlines(items)).toEqual(["Bills win", "Josh Allen stars"]);
  });

  it("matches case-insensitively on word boundaries only", () => {
    expect(headlineNameTier("JOSH ALLEN GOES OFF", "Josh Allen")).toBe(0);
    expect(headlineNameTier("allen, josh: the case for MVP", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Allensworth signs with the practice squad", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Joshua Allenby wins the golf tournament", "Josh Allen")).toBe(2);
  });

  it("counts possessives and trailing punctuation as naming the player", () => {
    expect(headlineNameTier("Allen's elbow is fine, per the team", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Injury update: Allen.", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Josh Allen's big day", "Josh Allen")).toBe(0);
  });

  it("ignores generational suffixes on either side", () => {
    expect(headlineNameTier("Marvin Harrison Jr. returns to practice", "Marvin Harrison Jr.")).toBe(0);
    expect(headlineNameTier("Marvin Harrison returns to practice", "Marvin Harrison Jr.")).toBe(0);
    expect(headlineNameTier("Harrison Jr. limited Wednesday", "Marvin Harrison Jr.")).toBe(1);
    expect(headlineNameTier("Ted Hurst III signs his rookie deal", "Ted Hurst III")).toBe(0);
  });

  it("handles hyphenated surnames in full, spaced, and shortened forms", () => {
    expect(headlineNameTier("Jaxon Smith-Njigba goes for 150 yards", "Jaxon Smith-Njigba")).toBe(0);
    expect(headlineNameTier("Smith-Njigba leads the league in receiving", "Jaxon Smith-Njigba")).toBe(1);
    expect(headlineNameTier("Njigba questionable for Sunday", "Jaxon Smith-Njigba")).toBe(1);
    // The generic first half alone does not count as naming him.
    expect(headlineNameTier("Smith signs a one-year deal", "Jaxon Smith-Njigba")).toBe(2);
  });

  it("handles apostrophes, initials, and periods in names", () => {
    expect(headlineNameTier("Ja'Marr Chase torches the secondary", "Ja'Marr Chase")).toBe(0);
    expect(headlineNameTier("Chase held without a catch", "Ja'Marr Chase")).toBe(1);
    expect(headlineNameTier("AJ Brown demands the ball", "A.J. Brown")).toBe(0);
    expect(headlineNameTier("A.J. Brown demands the ball", "AJ Brown")).toBe(0);
    expect(headlineNameTier("Amon-Ra St. Brown scores twice", "Amon-Ra St. Brown")).toBe(0);
    expect(headlineNameTier("Brown scores twice", "Amon-Ra St. Brown")).toBe(1);
  });

  it("falls back to incoming order for empty names or headlines", () => {
    expect(headlineNameTier("", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Josh Allen stars", "")).toBe(2);
    const ranked = rankPlayerNewsByHeadline([item("One"), item("Two")], "");
    expect(headlines(ranked)).toEqual(["One", "Two"]);
  });
});

describe("player-specific generated items", () => {
  it("keeps Sleeper injury updates in the primary group", () => {
    const items = [
      { change: "Jaxon Smith-Njigba breaks out again", source: "article" },
      { change: "Injury status changed from Questionable to Out.", source: "sleeper" },
      { change: "Josh Allen throws four touchdowns", source: "article" },
    ];
    expect(rankPlayerNewsByHeadline(items, "Josh Allen").map((i) => i.change)).toEqual([
      "Injury status changed from Questionable to Out.",
      "Josh Allen throws four touchdowns",
      "Jaxon Smith-Njigba breaks out again",
    ]);
  });
});

describe("review regressions", () => {
  it("joins dotted initials after a week number", () => {
    expect(headlineNameTier("Week 5: A.J. Brown returns to practice", "A.J. Brown")).toBe(0);
    expect(headlineNameTier("a C.J. Stroud update", "C.J. Stroud")).toBe(0);
  });
  it("does not rank another player with the same surname", () => {
    expect(headlineNameTier("Keenan Allen signs with the Colts", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Allen throws for four touchdowns", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Bills QB Allen throws for four touchdowns", "Josh Allen")).toBe(1);
  });
});

describe("surname label and case regressions", () => {
  it("handles uppercase given names and headline labels", () => {
    expect(headlineNameTier("KEENAN ALLEN signs with the Colts", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Update: Allen ruled out", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Injury Update: Allen ruled out Sunday", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Report: Allen ruled out Sunday", "Josh Allen")).toBe(1);
  });
});

describe("surname lead-in regressions", () => {
  it("covers three-letter uppercase given names and ordinary lead-ins", () => {
    expect(headlineNameTier("MAC JONES signs with the 49ers", "Daniel Jones")).toBe(2);
    expect(headlineNameTier("QB Jones throws", "Daniel Jones")).toBe(1);
    expect(headlineNameTier("Is Allen healthy?", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Start Allen in Week 5", "Josh Allen")).toBe(1);
  });
});

describe("compound surname regressions", () => {
  it("keeps St. Brown surname headlines in tier 1", () => {
    expect(headlineNameTier("St. Brown ruled out Sunday", "Amon-Ra St. Brown")).toBe(1);
    expect(headlineNameTier("Brown limited last Wednesday", "Amon-Ra St. Brown")).toBe(1);
  });
});

describe("initials and ambiguous surname regressions", () => {
  it("recognizes initial-based given names of other players", () => {
    expect(headlineNameTier("DJ Moore scores twice", "Elijah Moore")).toBe(2);
    expect(headlineNameTier("A.J. Brown ruled out Sunday", "Marquise Brown")).toBe(2);
    expect(headlineNameTier("A.J. Brown ruled out Sunday", "A.J. Brown")).toBe(0);
  });
  it("does not promote everyday-word surnames used as ordinary words", () => {
    expect(headlineNameTier("Ravens likely to rest starters in Week 18", "Isaiah Likely")).toBe(2);
    expect(headlineNameTier("Packers love their new receiving corps", "Jordan Love")).toBe(2);
    expect(headlineNameTier("Love throws for three touchdowns", "Jordan Love")).toBe(1);
  });
});

describe("punctuated given name regressions", () => {
  it("recognizes apostrophe and camel-case given names of other players", () => {
    expect(headlineNameTier("Wan'Dale Robinson catches two touchdowns", "Bijan Robinson")).toBe(2);
    expect(headlineNameTier("Wan’Dale Robinson catches two touchdowns", "Bijan Robinson")).toBe(2);
    expect(headlineNameTier("WanDale Robinson catches two touchdowns", "Bijan Robinson")).toBe(2);
    expect(headlineNameTier("Wan'Dale Robinson catches two touchdowns", "Wan'Dale Robinson")).toBe(0);
    expect(headlineNameTier("Robinson catches two touchdowns", "Bijan Robinson")).toBe(1);
  });
});

describe("hyphen, label position, and descriptive prefix regressions", () => {
  it("keeps hyphenated ambiguous surnames and descriptive prefixes in tier 1", () => {
    expect(headlineNameTier("Love-led Packers win again", "Jordan Love")).toBe(1);
    expect(headlineNameTier("Injured Allen misses practice", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Buffalo's Allen returns to practice", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Pro-Bowl Allen returns to practice", "Josh Allen")).toBe(1);
  });
  it("recognizes hyphenated given names of other players", () => {
    expect(headlineNameTier("Keenan-Ray Allen signs with the Colts", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Keenan Allen signs with the Colts", "Josh Allen")).toBe(2);
  });
  it("finds the label before the current surname occurrence", () => {
    expect(headlineNameTier("Ballentine Trade: Allen to the Bills", "Josh Allen")).toBe(1);
  });
});

describe("compound surname full-name regressions", () => {
  it("disambiguates full names before a St. Brown surname", () => {
    expect(headlineNameTier("Amon-Ra St. Brown scores twice", "Marquise Brown")).toBe(2);
    expect(headlineNameTier("Equanimeous St. Brown scores twice", "Amon-Ra St. Brown")).toBe(2);
    expect(headlineNameTier("Amon-Ra St. Brown scores twice", "Amon-Ra St. Brown")).toBe(0);
    expect(headlineNameTier("St. Brown ruled out Sunday", "Amon-Ra St. Brown")).toBe(1);
  });
});

describe("compound surname label, possessive place, and descriptor regressions", () => {
  it("keeps label and possessive place prefixes before St. Brown in tier 1", () => {
    expect(headlineNameTier("Analysis: St. Brown ruled out Sunday", "Amon-Ra St. Brown")).toBe(1);
    expect(headlineNameTier("Equanimeous St. Brown scores twice", "Amon-Ra St. Brown")).toBe(2);
    expect(headlineNameTier("Detroit's St. Brown ruled out", "Amon-Ra St. Brown")).toBe(1);
    expect(headlineNameTier("Detroit St. Brown ruled out", "Amon-Ra St. Brown")).toBe(2);
  });
  it("keeps hyphenated descriptors before a surname in tier 1", () => {
    expect(headlineNameTier("First-Team Allen returns", "Josh Allen")).toBe(1);
    expect(headlineNameTier("Keenan-Ray Allen signs with the Colts", "Josh Allen")).toBe(2);
    expect(headlineNameTier("Pro-Bowl Allen returns to practice", "Josh Allen")).toBe(1);
  });
});

describe("long label and compound surname ownership regressions", () => {
  it("keeps long labels before a surname or compound prefix in tier 1", () => {
    expect(
      headlineNameTier("Fantasy Football Week 5 Analysis: St. Brown ruled out", "Amon-Ra St. Brown"),
    ).toBe(1);
    expect(
      headlineNameTier("Fantasy Football Week 5 Analysis: Brown ruled out", "Amon-Ra St. Brown"),
    ).toBe(1);
    expect(headlineNameTier("Analysis: St. Brown ruled out", "Amon-Ra St. Brown")).toBe(1);
    expect(headlineNameTier("Equanimeous St. Brown scores twice", "Amon-Ra St. Brown")).toBe(2);
  });
  it("does not apply compound exceptions on another Brown card", () => {
    expect(headlineNameTier("Analysis: St. Brown ruled out Sunday", "Marquise Brown")).toBe(2);
    expect(headlineNameTier("Detroit's St. Brown ruled out", "Marquise Brown")).toBe(2);
    expect(headlineNameTier("St. Brown ruled out Sunday", "Marquise Brown")).toBe(2);
  });
});

describe("ambiguous surname possessives", () => {
  it("keeps possessive surname headlines in tier 1", () => {
    expect(headlineNameTier("Love's injury update", "Jordan Love")).toBe(1);
    expect(headlineNameTier("Young’s recovery timeline", "Bryce Young")).toBe(1);
  });
});
