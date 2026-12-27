// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. People,
// projects, addresses and accounts are never shortened: two may differ only in what would be left out.
// A branch the call's id settles is, last (`Room`). A line that does not fit then refuses the call
// (contracts/asking.ts).
import {
  addressed,
  addressedInFew,
  addressedOnce,
  firstShown,
  fittingStart,
  quotedName,
} from "person-approval/line";
import type { Whole } from "person-approval/line";

/** A name in quotes, whole, with all that nobody sees in it by its number (`quotedName`). */
export const whole = quotedName;

/**
 * A name or a title in quotes, or its start, at most `room` characters as shown, cut between characters.
 * For a text, such as a comment, `inQuotes` is `quotedText`.
 */
export const quoted = (
  words: string,
  room: number,
  inQuotes: Whole = whole
) => {
  const most = Math.max(room, LEAST);
  // Of a name the first character is always there.
  const start = fittingStart(words, most, inQuotes, inQuotes === whole);
  if (start === undefined) {
    return inQuotes(words);
  }
  return inQuotes(`${start}…`);
};

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined, say: Say) => {
  if (account === undefined) {
    // No account can be called that: a name has no blank.
    return say({
      brief: "the default",
      full: "default account",
      spare: "the default",
    });
  }
  // A name in connect is letters, digits and -, so nothing in it could pass for the end of the line.
  const bare = PLAIN.test(account) ? account : whole(account);
  return say({
    brief: bare,
    full: `account ${whole(account)}`,
    small: bare,
    spare: whole(account),
  });
};

/**
 * Words of the line itself: in full, in fewer words where that has no room, in the fewest small ones,
 * and in capitals where those have none either. Without `small` the spare words stand in for it, and
 * without `spare` the full ones.
 */
export interface Phrase {
  readonly brief: string;
  readonly full: string;
  readonly small?: string;
  readonly spare?: string;
}
/** Which of them a line is being written with. */
export type Say = (phrase: Phrase) => string;

/** What holds nothing that could be read as something else than a name: no blank, quote or comma. */
const PLAIN = /^[A-Za-z0-9][\w./+-]*$/u;
/** What makes a name look like one: `now`, or `now.`, would read as a word of the line. */
const LIKE_A_NAME = /[./_-][A-Za-z0-9]/u;
/** A branch, a tag, a folder or a file, whole: short of room without quotes, where it can do without. */
export const refSaid = (say: Say, ref: string) => {
  const bare = PLAIN.test(ref) && LIKE_A_NAME.test(ref) ? ref : whole(ref);
  return say({ brief: bare, full: whole(ref), spare: bare });
};

/**
 * A mail address, whole, with what is odd about it behind it, such as the letters an `xn--` host stands
 * for: it decides who gets in. Short of room such a host is said once, in those letters.
 */
export const addressSaid = (say: Say, address: string) =>
  say({
    brief: addressedInFew(address),
    full: addressed(address),
    small: addressedOnce(address),
  });

/** What a line may still leave out once its words are short and its texts are at their shortest. */
export interface Room {
  /** How long a branch the call's id already settles may be. */
  readonly names: number;
  /** Whether what is written into files, and the name of an environment, is shown. */
  readonly texts: boolean;
}

/**
 * A branch that the call's own id settles, and that is read again before anything changes: where
 * there is no room, its two ends. Any other branch is whole (`refSaid`). One of a merge request
 * (`refs/…`) or in quotes is whole too.
 */
export const settledRef = (say: Say, ref: string, { names }: Room) => {
  if (ref.length <= names || !PLAIN.test(ref) || ref.startsWith("refs/")) {
    return refSaid(say, ref);
  }
  const start = Math.ceil((names - 1) / 2);
  return `${ref.slice(0, start)}…${ref.slice(start + 1 - names)}`;
};

/** Whether a line has no room even in short words, and names are being cut. */
export const isTight = ({ names }: Room) => Number.isFinite(names);

/** What the gate shows of a line. */
const SHOWN = 256;

/** The shortest a text that is said at all gets. */
const LEAST = 8;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, LEAST] as const;
/** The shortest a text gets before the line's own words do. */
const ENOUGH = 20;

/** How long a name that may be cut may be, the longest that fits first. */
const NAMES = [60, 45, 36, 30, 24, 20] as const;
const WHOLE: Room = { names: Number.POSITIVE_INFINITY, texts: true };

export const FULL: Say = ({ full }) => full;
export const SPARE: Say = ({ full, spare }) => spare ?? full;
export const SMALL: Say = ({ full, small, spare }) => small ?? spare ?? full;
export const BRIEF: Say = ({ brief }) => brief;

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/**
 * The line a person approves: what the call does, then whose account it is. In full words with the
 * longest texts that leave the whole line shown; where even short texts do not, in fewer words, in the
 * fewest small ones, then in the capitals the README explains. Then the names that may be are cut, and last what goes into files
 * is left out.
 */
export const fitted = (
  says: (most: number, say: Say, room: Room) => string,
  account: string | undefined
) => {
  const line = (say: Say, most: number, room: Room) =>
    `${says(most, say, room)}. As ${asAccount(account, say)}`;
  const enough = LENGTHS.filter((most) => most >= ENOUGH);
  const words = (say: Say, lengths: readonly number[]) => ({
    lengths,
    says: (most: number) => line(say, most, WHOLE),
  });
  return firstShown([
    words(FULL, enough),
    words(SPARE, enough),
    words(SMALL, enough),
    words(BRIEF, LENGTHS),
    ...[true, false].map((texts) => ({
      lengths: [LEAST],
      says: (most: number) =>
        NAMES.map((names) => line(BRIEF, most, { names, texts })),
    })),
  ]);
};

/** What a call changes, only what was given: `rename it to "Home", close it`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts
    .filter((part) => part !== undefined && part !== false && part !== "")
    .join(", ");

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";
