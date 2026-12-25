import { surname } from "./short-name";

/**
 * News ingest attaches an article to every player named in its title or
 * summary, with no primary-subject flag. On a player card that lets a
 * mention-only item (another player's headline that names this player in
 * the summary) sit above news actually about the player. Rank by how the
 * headline itself names the player: full name first, surname next, and
 * mention-only items last. Nothing is hidden, and order within each group
 * is the incoming order.
 */

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

/** Lowercase word tokens: punctuation splits, apostrophes and accents fold. */
function tokens(text: string): string[] {
  const folded = text
    .replace(/&(?:amp|#0*38);/gi, "&")
    .replace(/&(?:apos|#0*39);/gi, "'")
    .replace(/&quot;/gi, '"')
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    // Possessives name the player too: "Allen's" should tokenize as "allen".
    .replace(/'s(?![a-z0-9])/g, "")
    .replace(/'/g, "");
  const words = folded.split(/[^a-z0-9]+/).filter(Boolean);
  // Merge runs of single letters so "A.J. Brown" and "AJ Brown" agree.
  const merged: string[] = [];
  for (const word of words) {
    const last = merged.at(-1);
    if (word.length === 1 && last !== undefined && last.length === 1) {
      merged[merged.length - 1] = last + word;
    } else {
      merged.push(word);
    }
  }
  return merged;
}

function containsSequence(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  return haystack.some((_, start) => needle.every((word, offset) => haystack[start + offset] === word));
}

/** 0 = headline names the player in full, 1 = surname only, 2 = mention-only. */
export function headlineNameTier(headline: string, playerName: string): 0 | 1 | 2 {
  const headlineTokens = tokens(headline);
  const nameTokens = tokens(playerName);
  while (nameTokens.length > 1 && NAME_SUFFIXES.has(nameTokens.at(-1)!)) nameTokens.pop();
  if (nameTokens.length === 0 || headlineTokens.length === 0) return 2;
  if (containsSequence(headlineTokens, nameTokens)) return 0;
  const surnameTokens = tokens(surname(playerName));
  if (containsSequence(headlineTokens, surnameTokens)) return 1;
  // Hyphenated surnames are often shortened to the last part in headlines
  // ("Njigba" for Smith-Njigba); the first part alone is too generic.
  const lastSurnameToken = surnameTokens.at(-1);
  if (surnameTokens.length > 1 && lastSurnameToken && headlineTokens.includes(lastSurnameToken)) return 1;
  return 2;
}

export function rankPlayerNewsByHeadline<T extends { change: string; source?: string | null }>(
  items: readonly T[],
  playerName: string,
): T[] {
  return items
    .map((item, index) => ({
      item,
      index,
      // Sleeper items are generated for this player alone (injury status and
      // notes), so they are primary even though the text names no one.
      tier: item.source === "sleeper" ? 0 : headlineNameTier(item.change, playerName),
    }))
    .sort((a, b) => a.tier - b.tier || a.index - b.index)
    .map(({ item }) => item);
}
