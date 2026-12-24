// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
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
  // A link is cut after its host or before it.
  if (/^[^\s/?#]/u.test(words.slice(start.length))) {
    start = start.replace(/https?:\/\/[^\s/?#]*$/iu, "");
  }
  return whole(`${start}…`);
};

/**
 * Where a link leads, at most `most` characters as shown but its scheme and host always whole: the
 * start of a host reads as another one. A name before an @ is no host and could pass for one, so only
 * its place is shown.
 */
export const quotedLink = (url: string, most: number) => {
  const { hash, host, password, pathname, protocol, search, username } =
    new URL(url);
  const named = username === "" && password === "" ? "" : "…@";
  const place = `${protocol}//${named}${host}`;
  const rest = `${pathname}${search}${hash}`;
  // The quotes, and the sign that more follows.
  return quoted(
    rest === "/" ? place : `${place}${rest}`,
    Math.max(most, place.length + 3)
  );
};

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, 10] as const;

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/**
 * The line a person approves: what the call does, then whose account it is and the id it names. The
 * id says nothing to a person and is in the call, so it is left out before a text is shortened.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  id: string
) => {
  const lines = LENGTHS.flatMap((most) => {
    const line = `${says(most)}. As ${asAccount(account)}`;
    return [`${line} (${id})`, line];
  });
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};
