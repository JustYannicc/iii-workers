// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
import {
  address,
  atLength,
  firstShown,
  linksFollow,
  startOfName,
  startOfText,
} from "person-approval/line";

import { textAt } from "./given.ts";
import type { Given } from "./given.ts";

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

/** The start of a name in quotes, at most `most` characters as shown, never cut inside an address. */
export const quoted = (words: string, most: number) => {
  const start = startOfName(words, most, whole);
  return whole(start === undefined ? words : `${start}…`);
};

/** How much of a long id tells two things of one name apart. */
const END = 6;
const NUMBER = /^\d+$/u;

/** An id beside a name: a number or a short one whole, the end of a long one, as in `…7d4ef5`. */
export const shownId = (id: string) =>
  id.length <= END || NUMBER.test(id) ? id : `…${id.slice(-END)}`;

/**
 * A long text, cut where it can be seen, with how long it is and whether links follow; a short one
 * whole.
 */
export const cut = (words: string, most: number) => {
  const start = startOfText(words, most, whole);
  if (start === undefined) {
    return whole(words);
  }
  const links = linksFollow(words.slice(start.length));
  return `${whole(`${start}…`)} (${words.length} characters${links === undefined ? "" : `, ${links}`})`;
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
