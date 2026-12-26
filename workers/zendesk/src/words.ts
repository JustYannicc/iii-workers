// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. People,
// groups, files, tags, addresses and accounts are never shortened: two may differ only in what would
// be left out. A line that does not fit then refuses the call (asking.ts).
import {
  address,
  atLength,
  firstShown,
  linksFollow,
  startOfText,
} from "person-approval/line";
import type { Try } from "person-approval/line";

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** Whether a text that is cut says that links follow: until a line has no room for it at all. */
let areLinksSaid = true;

/** A text in quotes, or its start, at most `room` characters as shown, and what is said of the rest. */
const cutTo = (words: string, room: number) => {
  const start = startOfText(words, Math.max(room, LEAST), whole);
  return start === undefined
    ? { isCut: false, links: undefined, shown: whole(words) }
    : {
        isCut: true,
        links: areLinksSaid
          ? linksFollow(words.slice(start.length))
          : undefined,
        shown: whole(`${start}…`),
      };
};

/** A text in quotes, or its start, never cut inside an address, and whether links follow in the rest. */
export const cut = (words: string, room: number) => {
  const { links, shown } = cutTo(words, room);
  return links === undefined ? shown : `${shown} (${links})`;
};

/** The same, and how long the whole of it is when it is cut. */
export const quoted = (words: string, room: number) => {
  const { isCut, links, shown } = cutTo(words, room);
  return isCut
    ? `${shown} (${words.length} characters${links === undefined ? "" : `, ${links}`})`
    : shown;
};

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** The shortest a text that is said at all gets. */
const LEAST = 8;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, LEAST] as const;

/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (words: string, most: number) =>
  atLength(address(words), most);

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/** The first line that is shown whole. That links follow in a text goes last, before the call is refused. */
const firstWhole = (tries: readonly Try[]) => {
  const line = firstShown(tries);
  if (isShown(line)) {
    return line;
  }
  areLinksSaid = false;
  try {
    return firstShown(tries);
  } finally {
    areLinksSaid = true;
  }
};

/**
 * The line a person approves: what the call does, then whose account it is. The longest texts that
 * leave the whole line shown.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined
) =>
  firstWhole([
    {
      lengths: LENGTHS,
      says: (most) => `${says(most)}. As ${asAccount(account)}`,
    },
  ]);

/**
 * `fitted`, and in brief where the person would not be shown all of it: what follows from a call is
 * no reason to refuse it.
 */
export const fittedOrBrief = (
  says: (most: number, isBrief: boolean) => string,
  account: string | undefined
) =>
  firstWhole(
    [false, true].map((isBrief) => ({
      lengths: LENGTHS,
      says: (most) => `${says(most, isBrief)}. As ${asAccount(account)}`,
    }))
  );

/** What a call changes, only what was given: `rename it to "Home", close it`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts
    .filter((part) => part !== undefined && part !== false && part !== "")
    .join(", ");

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";
