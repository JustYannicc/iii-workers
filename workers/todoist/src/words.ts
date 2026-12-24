// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets something is never shortened: two people may differ only in what would be left out.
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

/** The start of a text, at most `most` characters as `show` has it, cut between characters. */
const started = (
  words: string,
  most: number,
  show: (words: string) => string
) => {
  if (words.length <= most && show(words).length <= most) {
    return show(words);
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (show(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  return show(`${start}…`);
};

/** The start of a text in quotes. */
export const quoted = (words: string, most: number) =>
  started(words, most, whole);

/** The start of words this worker made itself, such as when a reminder goes off: without quotes. */
export const plain = (words: string, most: number) =>
  started(words, most, (text) =>
    text.replaceAll(/\p{Cc}/gu, " ").replaceAll(TURNING, " ")
  );

/** How many characters a text has: an emoji counts as one. */
const lengthOf = (words: string) => words.match(/./gsu)?.length ?? 0;

/** A text, and how long it is when not all of it is shown; `more` characters follow what is given. */
export const sized = (words: string, most: number, more = 0) => {
  const shown = quoted(words, most);
  return more === 0 && shown === whole(words)
    ? shown
    : `${shown} (${lengthOf(words) + more} characters)`;
};

/** As many of the names as fit in three times `most`, at least one, and how many more there are. */
export const listed = (names: readonly string[], most: number) => {
  const shown: string[] = [];
  let length = 0;
  for (const name of names) {
    const next = quoted(name, most);
    length += next.length + 2;
    if (shown.length > 0 && length > 3 * most) {
      break;
    }
    shown.push(next);
  }
  const more = names.length - shown.length;
  return `${shown.join(", ")}${more === 0 ? "" : ` and ${more} more`}`;
};

/** Which account a call acts for, whole: two may differ only at their end. connect takes 32 characters. */
export const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

const firstShown = (lines: readonly string[]) =>
  lines.find((line) => line.length <= SHOWN) ?? lines.at(-1) ?? "";

/** The line, its texts shortened alike until all of it is shown. */
export const shrunk = (says: (most: number) => string) =>
  firstShown(LENGTHS.map(says));

/**
 * The line a person approves: what the call does, then whose account it is and the id it names. The
 * id says nothing to a person and is in the call, so it is left out before a text is shortened.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  id: string
) =>
  firstShown(
    LENGTHS.flatMap((most) => {
      const line = `${says(most)}. As ${asAccount(account)}`;
      return [`${line} (${id})`, line];
    })
  );
