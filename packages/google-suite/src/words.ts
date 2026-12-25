// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. People,
// files, addresses and accounts are never shortened: two may differ only in what would be left out. A
// line that does not fit then refuses the call (asking.ts).
import { addressed, addressedInFew } from "person-approval/line";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/**
 * Characters nobody sees, that turn the direction of what follows them, or that end its line. What
 * joins an emoji's parts is left as it is.
 */
const TURNING =
  /(?!\u200D|\uFE0E|\uFE0F)(?:\p{Default_Ignorable_Code_Point}|\p{Cc}|\u2028|\u2029|\u2800)/gu;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** The start of a text in quotes, at most `room` characters as shown, cut between characters. */
export const quoted = (words: string, room: number) => {
  const most = Math.max(room, LEAST);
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

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** The shortest a text that is said at all gets. */
const LEAST = 8;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, LEAST] as const;

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/** How a line says an address: `addressed`, or `addressedInFew` where it has no room. */
export type SayAddress = (address: string) => string;

/**
 * The line a person approves: what the call does, then whose account it is. The longest texts that
 * leave the whole line shown; where even the shortest do not, without the small notes behind addresses.
 */
export const fitted = (
  says: (most: number, address: SayAddress) => string,
  account: string | undefined
) => {
  const lines = [addressed, addressedInFew].flatMap((address) =>
    LENGTHS.map((most) => `${says(most, address)}. As ${asAccount(account)}`)
  );
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";

/** The most of a text a call names a thing by, in characters, and the least of a longer one. */
export const ENOUGH = 200;
const AT_LEAST = 150;

/**
 * Whether `given` is how `text` begins, and enough of it to tell the person which one it is: the
 * whole of a short text. A longer one may be cut a little sooner, between two characters, since half
 * of one cannot be sent.
 */
export const begins = (text: string, given: string) =>
  text.length <= ENOUGH
    ? given === text
    : given.length >= AT_LEAST && text.startsWith(given);
