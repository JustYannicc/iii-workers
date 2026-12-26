// The people a comment names by address, whom Google tells, for the line the person approving it reads.
import { Schema } from "effect";
import { addressList, line, nothing } from "person-approval/line";
import type { Said } from "person-approval/line";

/**
 * Each sign that may be an address's, in another width too, with what stands right before it and
 * right after it. What stands after goes on to a space or a mark no domain has, so an address is
 * never taken for one that ends sooner. Curly quotes and long dashes are such marks, an ellipsis is
 * not: it may be read as dots. U+FEFF counts as a space in a pattern, but nobody sees it.
 */
const SIGNS =
  /(?<!\uFEFF|[^\s@＠﹫<>()[\]",;:])(?<before>(?:\uFEFF|[^\s@＠﹫<>()[\]",;:])*)(?<sign>[@＠﹫])(?=(?<after>(?:\uFEFF|[^\s!-,/:-@[-^`{-~’‘“”„‚«»–—])*))/gu;
/** A quote's opening mark, or a dash, right before an address: none of its name. */
const OPENING = /^[’‘“”„‚«»–—]+/u;
/** A domain in plain letters. A dot or a dash that a sentence puts behind it is none of it. */
const DOMAIN =
  /^(?<domain>[A-Za-z0-9]+(?:-+[A-Za-z0-9]+)*(?:\.[A-Za-z0-9]+(?:-+[A-Za-z0-9]+)*)+)[.-]*$/u;
const UNSEEN = /\p{Cf}|\p{Default_Ignorable_Code_Point}|(?!\s)\p{Cc}/u;
const SPACE = /^(?!\uFEFF)\s?$/u;

/** The addresses in a text, each whole; undefined when one of them cannot be told for certain. */
const addressesIn = (text: string): readonly string[] | undefined => {
  const found: string[] = [];
  let end = 0;
  for (const { groups, index } of text.matchAll(SIGNS)) {
    const { after = "", before = "", sign = "" } = groups ?? {};
    const at = index + before.length;
    // Something unseen may be a space to Google and nothing to the reader, or the other way round.
    if (UNSEEN.test(before) || UNSEEN.test(text.charAt(at + 1))) {
      return undefined;
    }
    // With a space on either side, a sign is no address's.
    if (!SPACE.test(text.charAt(at - 1)) && !SPACE.test(text.charAt(at + 1))) {
      const domain = DOMAIN.exec(after)?.groups?.domain;
      // Of two addresses with only a mark between them, the second begins where the first ends.
      const name = text.slice(Math.max(index, end), at).replace(OPENING, "");
      if (sign !== "@" || name === "" || domain === undefined) {
        return undefined;
      }
      found.push(`${name}@${domain}`);
      end = at + 1 + domain.length;
    }
  }
  return found;
};

/** The addresses a text names, each once. */
export const namedIn = (text: string): readonly string[] => [
  ...new Set(addressesIn(text)),
];

/** The same for the line, each whole. */
export const naming = (text: string): Said => {
  const named = namedIn(text);
  return named.length === 0 ? nothing : line`, naming ${addressList(named)}`;
};

/** Refuses a text with an address the line could not name, or would name otherwise than it stands. */
export const allNamed = Schema.makeFilter(
  (text: string) =>
    addressesIn(text) !== undefined ||
    "it may name somebody the person approving it would not read: write each address as name@example.com in plain letters with a space on both sides, and put a space before any other @"
);
