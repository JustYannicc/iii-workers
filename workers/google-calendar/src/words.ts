// The lines a person approves that are put together from texts, and their words in them. The gate cuts
// a line at 256 characters, so a long title or note is shortened here, where it can be seen, with its
// length. Nothing a call sends or loses is left out: what does not fit is refused. Names of people,
// addresses, calendars and accounts are never shortened: two may differ only in what would be left out.
import { inRoom } from "person-approval/line";
import type { Said } from "person-approval/line";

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

/**
 * A text in quotes, or its start, at most `most` characters as shown, cut between characters, and
 * how long the whole of it is.
 */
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
  return `${whole(`${start}…`)} (${words.length}${most < READABLE ? "" : " characters"})`;
};

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
const isShown = (line: string) => line.length <= SHOWN;

/** How a line is said at one length. */
export interface Room {
  /** Whether there is room for the long wording; the short one says the same. */
  readonly isAmple: boolean;
  /** How long each text may be. */
  readonly most: number;
}

/** What a piece says in that room, for the lines that are put together here. */
export const textOf = (piece: Said, { isAmple, most }: Room) =>
  inRoom(piece, { most, words: isAmple ? 0 : 1 });

/** The same for a piece that says one thing in every room, such as a time or a calendar's name. */
export const plainly = (piece: Said) =>
  textOf(piece, { isAmple: true, most: READABLE });

/** What a call does, as the person approving it reads it. */
export interface Line {
  readonly account?: string | undefined;
  readonly says: (room: Room) => string;
  /** What the line says instead when it does not fit. */
  readonly tooLong?: string;
}

/** The fullest first: all there is to say, then the short wording, its texts ever shorter. */
const ROOMS = [
  ...LENGTHS.flatMap((most) =>
    most >= READABLE ? [{ isAmple: true, most }] : []
  ),
  ...LENGTHS.map((most) => ({ isAmple: false, most })),
];

/** The fullest version of the line that the gate shows, or the shortest there is. */
const fitted = ({ account, says }: Line) => {
  // Its name whole: another account of the person's may begin the same.
  const whose =
    account === undefined ? "default account" : `account ${whole(account)}`;
  const lines = ROOMS.map((room) => `${says(room)}. As ${whose}`);
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/** Whether the person can read everything the line must name whole. */
export const isWhole = (line: Line) => isShown(fitted(line));

/** The line for the person, or that the call will be refused, which the contract then does. */
export const lineFor = (line: Line) => {
  const text = fitted(line);
  return isShown(text)
    ? text
    : `${line.tooLong ?? "Too much to show"}: this will be refused`;
};
