// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does.
// Whom it reaches, an address, an amount and an account are never shortened: two may differ only in
// what would be left out. A call whose line still does not fit is refused by its contract
// (`showsAll`). It needs no Node, so a contract can import it.
import * as Schema from "effect/Schema";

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

/** A long text as `quoted` has it, with how long it is when not all of it is shown. */
export const sized = (words: string, most: number) => {
  const shown = quoted(words, most);
  return shown === whole(words)
    ? shown
    : `${shown} (${words.length} characters)`;
};

const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [120, 90, 60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/**
 * The line a person approves: what the call does (`says`, given how long each of its texts may be),
 * then whose account it is and the id it names. The id says nothing to a person and is in the call,
 * so it is left out before a text is shortened. The shortest line when none fits.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  id?: string
) => {
  const lines = LENGTHS.flatMap((most) => {
    const line = `${says(most)}. As ${asAccount(account)}`;
    return id === undefined ? [line] : [`${line} (${id})`, line];
  });
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/** For a contract's input: refuses a call whose line would not show all that must be shown whole. */
export const showsAll = <I>(lineOf: (input: I) => string) =>
  Schema.makeFilter((input: I) =>
    isShown(lineOf(input))
      ? true
      : "the person could not read all of this in the 256 characters they are shown: do less in one call, or let them do it themselves"
  );

/**
 * The describe line of a contract that `showsAll` holds: the gate can ask for it before the call is
 * decoded, so a line that does not fit says that the call will be refused.
 */
export const orRefused =
  <I>(lineOf: (input: I) => string) =>
  (input: I) => {
    const line = lineOf(input);
    return isShown(line)
      ? line
      : "Too much to show in one line: this will be refused";
  };
