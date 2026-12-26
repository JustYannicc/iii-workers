// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
import { addressed, addressedInFew, addressedOnce } from "person-approval/line";

import { textAt } from "./given.ts";
import type { Given } from "./given.ts";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** Several texts, each whole: people, addresses. */
export const wholeList = (words: readonly string[]) =>
  words.map(whole).join(", ");

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
export const quoted = (words: string, most: number) => {
  if (words.length <= most && whole(words).length <= most) {
    return whole(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (whole(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return whole(`${start}…`);
};

/** How much of a long id tells two things of one name apart. */
const END = 6;
const NUMBER = /^\d+$/u;

/** An id beside a name: a number or a short one whole, the end of a long one, as in `…7d4ef5`. */
export const shownId = (id: string) =>
  id.length <= END || NUMBER.test(id) ? id : `…${id.slice(-END)}`;

/** A long text, cut where it can be seen, with how long it is; a short one whole. */
export const cut = (words: string, most: number) => {
  const shown = quoted(words, most);
  return shown === whole(words)
    ? shown
    : `${shown} (${words.length} characters)`;
};

/** What a call changes, only what was given: `name to "Home", due "2027-01-05"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

/** What the gate shows of a line. */
export const SHOWN = 256;

/** The two shortest a text of a line gets. */
const SHORT = 12;
const LEAST = 10;
/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, SHORT, LEAST] as const;

/** In what words an address stands where the texts of a line are at their shortest. */
const SHORT_OF_ROOM = new Map([
  [SHORT, addressedOnce],
  [LEAST, addressedInFew],
]);
/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (address: string, most: number) =>
  (SHORT_OF_ROOM.get(most) ?? addressed)(address);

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
export const fitted = (says: (most: number) => string, given: Given) => {
  const lines = LENGTHS.map((most) => `${says(most)}. As ${actingAs(given)}`);
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};
