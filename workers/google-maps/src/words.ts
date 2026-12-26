// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, with its length. Nothing a call sends or loses
// is left out: what does not fit is refused. Names of people, addresses and accounts are never
// shortened: two may differ only in what would be left out.
import { address, atLength, firstShown } from "person-approval/line";

const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** Characters nobody sees, that turn the direction of what follows them, or that end its line. */
const TURNING =
  /[\u0085\u00AD\u061C\u200B\u200C\u200E\u200F\u2028-\u202E\u2060\u2066-\u2069\uFEFF]/gu;

/** Below this a title says too little: the wording is cut before the texts are. */
const READABLE = 30;

/** A whole text in quotes, with what could pass for the end of it escaped. */
export const whole = (words: string) =>
  JSON.stringify(words).replaceAll(
    TURNING,
    (turning) => `\\u${turning.codePointAt(0)?.toString(16).padStart(4, "0")}`
  );

/** Whether all of a text shows in `most` characters. */
const fits = (words: string, most: number) =>
  words.length <= most && whole(words).length <= most;

/** The start of a text in quotes, at most `most` characters as shown, cut between characters. */
const startOf = (words: string, most: number) => {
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

/**
 * A text in quotes by how it begins, at most `most` characters as shown, and how long all of it is
 * when that is more; `more` is what the call itself leaves out.
 */
export const beginning = (starts: string, more: number, most: number) =>
  more === 0 && fits(starts, most)
    ? whole(starts)
    : `${startOf(starts, most)} (${starts.length + more}${most < READABLE ? "" : " characters"})`;

/** A text in quotes, or its start and how long the whole of it is. */
export const quoted = (words: string, most: number) =>
  beginning(words, 0, most);

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
const isShown = (line: string) => line.length <= SHOWN;

/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (words: string, most: number) =>
  atLength(address(words), most);
/** Somebody by their mail address, or by their name where that is what there is: it may have any letters. */
export const personSaid = (person: string, most: number) =>
  person.includes("@") ? addressSaid(person, most) : whole(person);

/** How a line is said at one length. */
export interface Room {
  /** Whether there is room for the long wording; the short one says the same. */
  readonly isAmple: boolean;
  /** How long each text may be. */
  readonly most: number;
  /** Everyone in `people`, where they belong in the line; empty for nobody. */
  readonly people: string;
}

/** What a call does, as the person approving it reads it. */
export interface Line {
  readonly account?: string | undefined;
  /** Whom the call adds or takes off, each as the line names them, whole. */
  readonly people?: readonly string[];
  readonly says: (room: Room) => string;
  /** What the line says instead when more than its people do not fit. */
  readonly tooLong?: string;
}

/** The fullest first: all there is to say, then the short wording, its texts ever shorter. */
const WORDINGS = [
  { isAmple: true, lengths: LENGTHS.filter((most) => most >= READABLE) },
  { isAmple: false, lengths: LENGTHS },
];

/** The fullest version of the line that the gate shows, or the shortest there is. */
const fitted = ({ account, says }: Line, people: string) => {
  // Its name whole: another account of the person's may begin the same.
  const whose =
    account === undefined ? "default account" : `account ${whole(account)}`;
  return firstShown(
    WORDINGS.map(({ isAmple, lengths }) => ({
      lengths,
      says: (most) => `${says({ isAmple, most, people })}. As ${whose}`,
    }))
  );
};

/** Whether the person can read everyone and everything the line must name whole. */
export const isWhole = (line: Line) =>
  isShown(fitted(line, (line.people ?? []).join(", ")));

/**
 * The line for the person. One that has no room for everyone names those it can, how many more
 * there are, and that the call will be refused: the contract refuses it, after the person was asked.
 */
export const lineFor = (line: Line) => {
  if (isWhole(line)) {
    return fitted(line, (line.people ?? []).join(", "));
  }
  const people = line.people ?? [];
  const shorter = people.map((_, left) => {
    const named = people.slice(0, -1 - left);
    const more = `and ${left + 1} MORE who do not fit: this will be REFUSED`;
    return fitted(line, [...named, more].join(", "));
  });
  return (
    shorter.find(isShown) ??
    `${line.tooLong ?? "Too much to show"}: this will be refused`
  );
};
