// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. People,
// dashboards, data sources, labels, addresses and accounts are never shortened: two may differ only
// in what would be left out. A line that does not fit then refuses the call (asking.ts).
import type { Schema } from "effect";
import { address, atLength, firstShown } from "person-approval/line";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** As much of an id as is shown where the whole of it leaves no room. */
const ID_START = 8;

const writtenOut = (one: string) => {
  const code = (one.codePointAt(0) ?? 0).toString(16);
  return code.length > 4 ? `\\u{${code}}` : `\\u${code.padStart(4, "0")}`;
};
/** A text with what turns its direction or hides in it written out. */
const seen = (words: string) => words.replaceAll(TURNING, writtenOut);

/** What looks like a space or like nothing: two texts that differ only there read the same. */
const BLANKS = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]|[^\S ]/gu;

/** Of a text longer than a whole line no more than that is worked on: with it no line fits. */
const inQuotes = (words: string) => JSON.stringify(words.slice(0, SHOWN + 1));

/** Every space after another: where the line is shown, several may fold into one. */
const FOLDING = /(?<= ) /gu;

/** An address in quotes, whole; what it holds may be a query, whose spaces stay as they are. */
export const wholeAddress = (words: string) =>
  inQuotes(words).replaceAll(BLANKS, writtenOut);

/** A name in quotes, whole, with what could pass for the end of it or for another name written out. */
export const whole = (words: string) =>
  wholeAddress(words).replaceAll(FOLDING, writtenOut);

/** A value as JSON, whole: its own quotes hold every text in it. */
export const wholeJson = (value: typeof Schema.Json.Type) =>
  seen(JSON.stringify(value).slice(0, SHOWN + 1));

/** The longest start of a text that is no longer than `most` as shown, cut between characters. */
const startOf = (
  words: string,
  most: number,
  show: (start: string) => string
) => {
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (show(`${start}${segment}`).length > most) {
      break;
    }
    start += segment;
  }
  return show(start);
};

/** How long the whole of a text is; the gate's card shows one of up to as many characters whole. */
export const lengthOf = (length: number) =>
  length > SHOWN
    ? ` READ ALL ${length} CHARACTERS BELOW`
    : ` (${length} characters)`;

/** A text as `show` has it, or its start and how long the whole of it is, when that is shorter. */
const within = (
  words: string,
  room: number,
  show: (words: string) => string,
  showStart: (start: string) => string
) => {
  // One longer than a line is never shown whole, nor worked on whole.
  const all = words.length > SHOWN ? undefined : show(words);
  const most = Math.min(Math.max(room, LEAST), SHOWN);
  if (all !== undefined && all.length <= most) {
    return all;
  }
  const start = `${startOf(words, most, showStart)}${lengthOf(words.length)}`;
  return all === undefined || start.length < all.length ? start : all;
};

/**
 * A text in quotes, or its start, at most `room` characters as shown, cut between characters, and
 * how long the whole of it is. Whole when that is no longer.
 */
export const quoted = (words: string, room: number) =>
  within(
    words,
    room,
    (all) => seen(inQuotes(all)),
    (start) => seen(inQuotes(`${start}…`))
  );

/** The start of a JSON text, the string it is cut in closed: what follows is not in its quotes. */
const closed = (start: string) => {
  // Half an escape would take the quote that closes it.
  const isHalf = /(?<!\\)(?:\\\\)*\\$/u.test(start);
  const kept = isHalf ? start.slice(0, -1) : start;
  const quotes = kept.replaceAll(/\\./gsu, "").split('"').length - 1;
  return seen(`${kept}…${quotes % 2 === 1 ? '"' : ""}`);
};

/** The same for JSON, whose own quotes hold every text in it. */
export const json = (written: string, room: number) =>
  within(written, room, seen, closed);

/** The start of a text of at most `room` characters, cut between them, where it is longer. */
export const startIfLonger = (words: string, room: number) =>
  words.length > room ? startOf(words, room, (start) => `${start}…`) : words;

/** How an id is said beside a name that alone says which it is. */
export type IdShown = "cut" | "none" | "whole";
/** An id beside such a name: whole, its start, or not at all. */
export const idBeside = (id: string, shown: IdShown) => {
  if (shown === "none") {
    return "";
  }
  return shown === "cut" && id.length > ID_START + 1
    ? ` (${id.slice(0, ID_START)}…)`
    : ` (${id})`;
};

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
export const SHOWN = 256;

/** The shortest a text that is said at all gets. */
const LEAST = 8;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, LEAST] as const;

/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (words: string, most: number) =>
  atLength(address(words), most);

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/** The same in several wordings, the fullest first. */
export const fittedOrBrief = (
  wordings: readonly ((most: number) => string)[],
  account: string | undefined,
  lengths: readonly number[] = LENGTHS
) =>
  firstShown(
    wordings.map((says) => ({
      lengths,
      says: (most) => `${says(most)}. As ${asAccount(account)}`,
    }))
  );

/**
 * The line a person approves: what the call does, then whose account it is. The longest texts that
 * leave the whole line shown.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  lengths: readonly number[] = LENGTHS
) => fittedOrBrief([says], account, lengths);

/** What a call changes, only what was given: `rename it to "Home", close it`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts
    .filter((part) => part !== undefined && part !== false && part !== "")
    .join(", ");

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";
