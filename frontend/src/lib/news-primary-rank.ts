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
    // Join dotted initials up front (A.J. -> aj) so a preceding single
    // token like the 5 in "Week 5: A.J. Brown" is not merged into them.
    .replace(/(?<![a-z0-9])([a-z])\.\s?([a-z])\.(?![a-z0-9])/gi, " $1$2 ")
    .replace(/'/g, "");
  const words = folded.split(/[^a-z0-9]+/).filter(Boolean);
  // Merge runs of single letters so "A.J. Brown" and "AJ Brown" agree.
  const merged: string[] = [];
  for (const word of words) {
    const last = merged.at(-1);
    if (/^[a-z]$/.test(word) && last !== undefined && /^[a-z]$/.test(last)) {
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
  if (
    containsSequence(headlineTokens, surnameTokens) &&
    surnameIsCapitalizedWhenAmbiguous(headline, surnameTokens) &&
    !surnameBelongsToAnother(headline, surnameTokens, nameTokens)
  ) return 1;
  // Hyphenated surnames are often shortened to the last part in headlines
  // ("Njigba" for Smith-Njigba); the first part alone is too generic.
  const lastSurnameToken = surnameTokens.at(-1);
  if (surnameTokens.length > 1 && lastSurnameToken && headlineTokens.includes(lastSurnameToken)) return 1;
  return 2;
}

// Surnames that are everyday words need a capitalized headline occurrence,
// mirroring LAST_NAME_ONLY_STOPLIST in api/_lib/article-feeds.ts.
const AMBIGUOUS_SURNAMES = new Set([
  "bell", "best", "black", "burden", "chase", "day", "field", "golden", "good", "gray",
  "green", "hardy", "hunt", "key", "king", "lane", "law", "likely", "little", "london",
  "long", "love", "may", "north", "price", "rose", "rush", "sharp", "short", "still",
  "stone", "street", "strong", "sweet", "swift", "west", "white", "wise", "worthy", "young",
]);

function surnameIsCapitalizedWhenAmbiguous(headline: string, surnameTokens: string[]): boolean {
  if (surnameTokens.length !== 1 || !AMBIGUOUS_SURNAMES.has(surnameTokens[0]!)) return true;
  return headline
    // Hyphens split here as in tokens(), so "Love-led" still names Love.
    .split(/[^A-Za-z0-9'’]+/)
    .filter(Boolean)
    .some((word) => word.replace(/['’]s$/i, "").toLowerCase() === surnameTokens[0] && /^[A-Z]/.test(word));
}

const SURNAME_PREFIX_ALLOW = new Set([
  // Team nicknames and role words can precede a surname-only reference
  // ("Bills QB Allen throws"); a capitalized given name cannot.
  "bills", "dolphins", "patriots", "jets", "ravens", "bengals", "browns", "steelers",
  "texans", "colts", "jaguars", "titans", "broncos", "chiefs", "raiders", "chargers",
  "cowboys", "giants", "eagles", "commanders", "bears", "lions", "packers", "vikings",
  "falcons", "panthers", "saints", "buccaneers", "bucs", "cardinals", "rams", "niners",
  "49ers", "seahawks", "qb", "rb", "wr", "te", "k", "dst", "star", "veteran", "rookie",
  "the", "a", "an", "update", "report", "news", "injury", "breaking", "watch", "status",
  "st", "saint", "is", "start", "sit", "why", "how", "what", "when", "will", "can", "should", "nfl",
  "pro", "injured", "healthy", "questionable", "doubtful", "suspended", "benched",
  "returning", "activated", "inactive", "active",
]);

// Possessive team-place prefixes ("Buffalo's Allen returns") name the team,
// not another player. Only applied to the possessive form, so a bare city
// word that is also a given name still counts as a conflicting name.
// Hyphenated descriptors ("First-Team Allen returns") are not given names.
const HYPHEN_DESCRIPTOR_ALLOW = new Set(["first", "team", "time", "year", "all", "bowl"]);

const POSSESSIVE_PLACE_ALLOW = new Set([
  "buffalo", "miami", "baltimore", "cincinnati", "cleveland", "pittsburgh", "houston",
  "indianapolis", "jacksonville", "tennessee", "denver", "dallas", "philadelphia",
  "washington", "chicago", "detroit", "minnesota", "atlanta", "carolina", "arizona",
  "seattle", "tampa", "vegas", "angeles", "francisco", "orleans", "england", "york",
  "city", "bay", "green",
]);

/**
 * True when every surname occurrence is immediately preceded by a
 * capitalized word that reads as another player's given name
 * ("Keenan Allen signs..." on Josh Allen's card).
 */
function givenNameShape(word: string): boolean {
  // Punctuated and camel-case given names count too: Wan'Dale, Wan’Dale,
  // WanDale, Ja'Marr, and D'Andre all name another player before a surname.
  const stripped = word.replace(/['’]/g, "");
  return (
    /^[A-Z][a-z]+(?:[A-Z][a-z]+)*$/.test(stripped) ||
    /^[A-Z](?:[A-Z][a-z]+)+$/.test(stripped) ||
    /^[A-Z]{3,}$/.test(stripped)
  );
}

function surnameBelongsToAnother(headline: string, surnameTokens: string[], nameTokens: string[]): boolean {
  const matches = [...headline.matchAll(/[A-Za-z0-9'’-]+/g)];
  const rawWords = matches.map((match) => match[0]);
  const normalized = rawWords.map((word) => tokens(word)[0] ?? "");
  let sawSurname = false;
  for (let i = 0; i + surnameTokens.length <= normalized.length; i += 1) {
    if (!surnameTokens.every((token, offset) => normalized[i + offset] === token)) continue;
    sawSurname = true;
    const prevRaw = rawWords[i - 1] ?? "";
    const prev = normalized[i - 1] ?? "";
    // A surname right after label punctuation ("Injury Update: Allen...")
    // starts a new clause, so the label word is not a given name. Use this
    // occurrence's own position, not the first substring match, which can
    // sit inside an earlier word ("Ballentine Trade: Allen...").
    const beforeSurname = headline.slice(0, matches[i]!.index);
    const afterLabel = /[:\u2013\u2014-]\s*$/.test(beforeSurname);
    const prevPrevRaw = rawWords[i - 2] ?? "";
    const initialsBefore =
      (/^[A-Z]{2}$/.test(prevRaw) && prev !== nameTokens[0]) ||
      (/^[A-Z]$/.test(prevRaw) && /^[A-Z]$/.test(prevPrevRaw) &&
        (prevPrevRaw + prevRaw).toLowerCase() !== nameTokens[0]);
    // Hyphenated given names ("Keenan-Ray Allen") count when every part is
    // capitalized and no part is an allowed prefix, so "Pro-Bowl Allen"
    // stays a surname reference.
    const hyphenParts = prevRaw.split("-");
    const hyphenatedGivenName =
      hyphenParts.length > 1 &&
      hyphenParts.every(
        (part) =>
          givenNameShape(part) &&
          !SURNAME_PREFIX_ALLOW.has(part.toLowerCase()) &&
          !HYPHEN_DESCRIPTOR_ALLOW.has(part.toLowerCase()),
      );
    const possessivePlace = /['’]s$/i.test(prevRaw) && POSSESSIVE_PLACE_ALLOW.has(prev);
    // Compound surname prefixes ("St. Brown") are allowed on their own, but
    // a conflicting given name before the prefix ("Amon-Ra St. Brown" on
    // Marquise Brown's card) still names another player.
    const compoundPrefix = prev === "st" || prev === "saint";
    const beforePrefixRaw = rawWords[i - 2] ?? "";
    const beforePrefix = normalized[i - 2] ?? "";
    const beforePrefixParts = beforePrefixRaw.split("-");
    // Label punctuation before the compound prefix ("Analysis: St. Brown
    // ruled out") and possessive team places ("Detroit's St. Brown") name
    // no other player, same as before a plain surname.
    const labelBeforePrefix =
      i >= 2 && /[:\u2013\u2014-]\s*$/.test(headline.slice(0, matches[i - 1]!.index));
    const possessivePlaceBeforePrefix =
      /['’]s$/i.test(beforePrefixRaw) && POSSESSIVE_PLACE_ALLOW.has(beforePrefix);
    // The compound exceptions apply only when St. or Saint is part of this
    // player's own surname; on Marquise Brown's card, St. Brown names
    // another player however it is introduced.
    const playerPrefix = nameTokens.at(-2) ?? "";
    const compoundMatchesPlayer =
      compoundPrefix &&
      (playerPrefix === prev ||
        (prev === "st" && playerPrefix === "saint") ||
        (prev === "saint" && playerPrefix === "st"));
    const conflictingNameBeforePrefix =
      (givenNameShape(beforePrefixRaw) ||
        (beforePrefixParts.length > 1 &&
          beforePrefixParts.every(
            (part) =>
              givenNameShape(part) &&
              !SURNAME_PREFIX_ALLOW.has(part.toLowerCase()) &&
              !HYPHEN_DESCRIPTOR_ALLOW.has(part.toLowerCase()),
          )) ||
        (/^[A-Z]$/.test(beforePrefixRaw) && /^[A-Z]$/.test(rawWords[i - 3] ?? ""))) &&
      !SURNAME_PREFIX_ALLOW.has(beforePrefix) &&
      !nameTokens.includes(beforePrefix);
    const beforePrefixGivenName =
      compoundPrefix &&
      (!compoundMatchesPlayer ||
        (!labelBeforePrefix && !possessivePlaceBeforePrefix && conflictingNameBeforePrefix));
    const looksLikeGivenName =
      !afterLabel &&
      !possessivePlace &&
      (beforePrefixGivenName ||
        (!compoundPrefix &&
          (initialsBefore || givenNameShape(prevRaw) || hyphenatedGivenName) &&
          !SURNAME_PREFIX_ALLOW.has(prev) &&
          prev !== nameTokens[0]));
    if (!looksLikeGivenName) return false;
  }
  return sawSurname;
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
