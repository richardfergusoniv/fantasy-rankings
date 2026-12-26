/**
 * Plain-language definitions for the abbreviations the app prints. One map, so
 * a term reads the same on the player card, the team card and the tools.
 * Surfaced by `components/glossary-note.tsx`.
 */
export const GLOSSARY = {
  PROE: {
    name: "Pass rate over expected",
    meaning: "How much more or less a team throws than the down, distance and score would predict. Above zero is pass-heavy.",
  },
  CPOE: {
    name: "Completion % over expected",
    meaning: "Completion rate compared with what the difficulty of his throws predicts. Above zero is more accurate than expected.",
  },
  EPA: {
    name: "Expected points added",
    meaning: "How far a play moves the points his team is expected to score on the drive. Above zero helps the offense.",
  },
  FPA: {
    name: "Fantasy points allowed",
    meaning: "The fantasy points a defense gives up to a position. More allowed is an easier matchup.",
  },
  SoS: {
    name: "Strength of schedule",
    meaning: "How this opponent's defense ranks against his position, out of 32. #1 is the easiest matchup.",
  },
  "All-play": {
    name: "All-play record",
    meaning: "Your record if you had played every other team in the league each week, so one unlucky matchup counts less.",
  },
  FAAB: {
    name: "Free agent acquisition budget",
    meaning: "The season-long budget you bid from to claim players off waivers. The highest bid wins the player.",
  },
} as const satisfies Record<string, { name: string; meaning: string }>;

export type GlossaryTerm = keyof typeof GLOSSARY;

/** Terms in the order asked for, without repeats, so a caller can pass whatever its view prints. */
export function glossaryEntries(terms: readonly GlossaryTerm[]): Array<{ term: GlossaryTerm; name: string; meaning: string }> {
  return [...new Set(terms)].map((term) => ({ term, ...GLOSSARY[term] }));
}

/** The disclosure's label: "What is SoS?", "What are CPOE and EPA?", "What are PROE, CPOE and EPA?". */
export function glossaryPrompt(terms: readonly GlossaryTerm[]): string {
  const unique = [...new Set(terms)];
  if (unique.length === 0) return "";
  if (unique.length === 1) return `What is ${unique[0]}?`;
  return `What are ${unique.slice(0, -1).join(", ")} and ${unique[unique.length - 1]}?`;
}

/**
 * The glossary terms that appear, as whole words, in the labels a view prints
 * ("EPA / play" → EPA), in glossary order. Lets a view with changing metrics
 * explain only what is on screen.
 */
export function glossaryTermsIn(labels: ReadonlyArray<string | null | undefined>): GlossaryTerm[] {
  const text = labels.filter(Boolean).join(" | ");
  return (Object.keys(GLOSSARY) as GlossaryTerm[]).filter((term) => new RegExp(`(^|[^A-Za-z])${term}([^A-Za-z]|$)`).test(text));
}
