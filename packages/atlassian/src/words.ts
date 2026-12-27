// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
import {
  address,
  atLength,
  firstShown,
  linksFollow,
  quotedName,
  quotedText,
  startOfName,
  startOfText,
} from "person-approval/line";
import type { Whole } from "person-approval/line";

import { textAt } from "./given.ts";
import type { Given } from "./given.ts";

/** A name in quotes, whole, with all that nobody sees in it by its number (`quotedName`). */
export const whole = quotedName;

/** Several texts, each whole: people, addresses. */
export const wholeList = (words: readonly string[]) =>
  words.map(whole).join(", ");

/**
 * A name or a title in quotes, or its start, at most `most` characters as shown, never cut inside an
 * address. For a text, such as a comment, `inQuotes` is `quotedText`.
 */
export const quoted = (
  words: string,
  most: number,
  inQuotes: Whole = whole
) => {
  const start = startOfName(words, most, inQuotes);
  return inQuotes(start === undefined ? words : `${start}…`);
};

/** How much of a long id tells two things of one name apart. */
const END = 6;
const NUMBER = /^\d+$/u;
/** Ids and keys as Atlassian writes them; any other could pass for the line's words. */
const PLAIN_ID = /^[\w:.-]+$/u;

/** An id or a key, whole: `PROJ-1`. One Atlassian would not write stands in quotes, as a name does. */
export const wholeId = (id: string) => (PLAIN_ID.test(id) ? id : whole(id));

/** How many there are, as the names of a call have it: `12`, `more than 250`. */
export const countSaid = (many: string) =>
  /^more than \d+$/u.test(many) ? many : wholeId(many);

/** An id beside a name: a number or a short one whole, the end of a long one, as in `…7d4ef5`. */
export const shownId = (id: string) =>
  id.length <= END || NUMBER.test(id) || !PLAIN_ID.test(id)
    ? wholeId(id)
    : `…${id.slice(-END)}`;

/**
 * A long text, cut where it can be seen, with how long it is and whether links follow; a short one
 * whole. For a name, such as a label, `inQuotes` is `whole`.
 */
export const cut = (
  words: string,
  most: number,
  inQuotes: Whole = quotedText
) => {
  const start = startOfText(words, most, inQuotes, inQuotes === whole);
  if (start === undefined) {
    return inQuotes(words);
  }
  const links = linksFollow(words.slice(start.length));
  return `${inQuotes(`${start}…`)} (${words.length} characters${links === undefined ? "" : `, ${links}`})`;
};

/** What a call changes, only what was given: `name to "Home", due "2027-01-05"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

/** What the gate shows of a line. */
export const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (words: string, most: number) =>
  atLength(address(words), most);

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/** Whose account a call acts for and on which site, each name whole: another may begin the same. */
const actingAs = (given: Given) => {
  const account = textAt(given, "account");
  const site = textAt(given, "site");
  const as =
    account === undefined ? "default account" : `account ${whole(account)}`;
  return site === undefined ? as : `${as} on ${whole(site)}`;
};

/**
 * The line a person approves: what the call does, then whose account it is. Its texts are shortened
 * until it fits; one that never does is handed back as it is, for `isShown` to refuse.
 */
export const fitted = (says: (most: number) => string, given: Given) =>
  firstShown([
    {
      lengths: LENGTHS,
      says: (most) => `${says(most)}. As ${actingAs(given)}`,
    },
  ]);
