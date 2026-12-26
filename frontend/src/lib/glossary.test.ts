import { describe, expect, it } from "vitest";
import { GLOSSARY, glossaryEntries, glossaryPrompt, glossaryTermsIn, type GlossaryTerm } from "./glossary";

describe("GLOSSARY", () => {
  it("defines every abbreviation the app prints", () => {
    expect(Object.keys(GLOSSARY).sort()).toEqual(["All-play", "CPOE", "EPA", "FAAB", "FPA", "PROE", "SoS"]);
  });

  it("gives each term a spelled-out name and a one- or two-sentence meaning", () => {
    for (const [term, entry] of Object.entries(GLOSSARY)) {
      expect(entry.name.length, term).toBeGreaterThan(5);
      expect(entry.meaning, term).toMatch(/\.$/);
      expect(entry.meaning.length, term).toBeLessThanOrEqual(140);
    }
  });
});

describe("glossaryEntries", () => {
  it("keeps the caller's order and drops repeats", () => {
    const terms: GlossaryTerm[] = ["EPA", "CPOE", "EPA"];
    expect(glossaryEntries(terms).map((entry) => entry.term)).toEqual(["EPA", "CPOE"]);
    expect(glossaryEntries(terms)[1]).toEqual({ term: "CPOE", ...GLOSSARY.CPOE });
  });
});

describe("glossaryPrompt", () => {
  it("asks about one, two or several terms", () => {
    expect(glossaryPrompt([])).toBe("");
    expect(glossaryPrompt(["SoS"])).toBe("What is SoS?");
    expect(glossaryPrompt(["CPOE", "EPA"])).toBe("What are CPOE and EPA?");
    expect(glossaryPrompt(["PROE", "CPOE", "EPA", "CPOE"])).toBe("What are PROE, CPOE and EPA?");
  });
});

describe("glossaryTermsIn", () => {
  it("finds the terms a view's labels print, as whole words", () => {
    expect(glossaryTermsIn(["Completion rate", "CPOE", "EPA / play"])).toEqual(["CPOE", "EPA"]);
    expect(glossaryTermsIn(["Rushing EPA / game", "Rush EPA"])).toEqual(["EPA"]);
    expect(glossaryTermsIn(["Pace x PROE", "FPA heatmap"])).toEqual(["PROE", "FPA"]);
  });

  it("ignores labels without a term, empty labels and look-alike words", () => {
    expect(glossaryTermsIn(["Targets / game", null, undefined, ""])).toEqual([]);
    expect(glossaryTermsIn(["REPAIR rate", "sos"])).toEqual([]);
  });
});
