// Names and titles as a person sees them.

/**
 * On one line, without the characters that show nothing or turn the reading round. Only what no text
 * needs is taken out whole; anything else becomes a space, so that two halves never join.
 */
export const seen = (text: string): string =>
  text
    .replaceAll(/\p{Cf}/gu, "")
    .replaceAll(/[\s\p{C}\p{Default_Ignorable_Code_Point}]+/gu, " ")
    .trim();

/**
 * A longer text the same way, with its lines, and with the two joiners that some scripts and emoji
 * need. A tab between two values is what keeps them apart (`apart` in links.ts), so it is a space.
 */
export const readable = (text: string): string =>
  text
    .replaceAll(/(?![\u200C\u200D])\p{Cf}/gu, "")
    // Each run of blanks in one go: a stranger's text may be nothing but blanks, a million of them.
    .replaceAll(/(?:(?![\n\u200C\u200D])[\s\p{C}])+/gu, " ")
    .replaceAll(" \n", "\n")
    .trim();

/** Whether anything of it is a letter, a digit or a picture a person can see. */
export const isNamed = (name: string): boolean =>
  /[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(seen(name));
