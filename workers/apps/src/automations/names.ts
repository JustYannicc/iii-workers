// Names and titles as a person sees them.

/**
 * On one line, without the characters that show nothing or turn the reading round. Only what no text
 * needs is taken out whole; anything else becomes a space, so that two halves never join.
 */
export const seen = (text: string): string =>
  text
    .replaceAll(/\p{Cf}/gu, "")
    .replaceAll(/[\s\p{C}\p{Default_Ignorable_Code_Point}]{1,1000}/gu, " ")
    .replaceAll(/ {2,}/gu, " ")
    .trim();

/**
 * A longer text the same way, with its lines, and with the two joiners that some scripts and emoji
 * need. A tab between two values is what keeps them apart (`apart` in links.ts), so it is a space.
 */
export const readable = (text: string): string =>
  text
    .replaceAll(/(?![\u200C\u200D])\p{Cf}/gu, "")
    // Runs of blanks in one go, a thousand at most: a stranger's text may be nothing but blanks, and
    // one run of millions is more than the regex engine's stack holds.
    .replaceAll(/(?:(?![\n\u200C\u200D])[\s\p{C}]){1,1000}/gu, " ")
    .replaceAll(/ {2,}/gu, " ")
    .replaceAll(" \n", "\n")
    .trim();

/** Whether anything of it is a letter, a digit or a picture a person can see. */
export const isNamed = (name: string): boolean =>
  /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(seen(name));
