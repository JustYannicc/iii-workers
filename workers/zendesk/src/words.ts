// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. People,
// groups, files, tags, addresses and accounts are never shortened: two may differ only in what would
// be left out. A line that does not fit then refuses the call (asking.ts).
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

/** A text in quotes, or its start, at most `room` characters as shown, cut between characters. */
export const cut = (words: string, room: number) => {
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

/** The same, and how long the whole of it is when it is cut. */
export const quoted = (words: string, room: number) => {
  const shown = cut(words, room);
  return shown === whole(words)
    ? shown
    : `${shown} (${words.length} characters)`;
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

/**
 * The line a person approves: what the call does, then whose account it is. The longest texts that
 * leave the whole line shown.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined
) => {
  const lines = LENGTHS.map(
    (most) => `${says(most)}. As ${asAccount(account)}`
  );
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};

/**
 * `fitted`, and in brief where the person would not be shown all of it: what follows from a call is
 * no reason to refuse it.
 */
export const fittedOrBrief = (
  says: (most: number, isBrief: boolean) => string,
  account: string | undefined
) => {
  const full = fitted((most) => says(most, false), account);
  return isShown(full) ? full : fitted((most) => says(most, true), account);
};

/** What a call changes, only what was given: `rename it to "Home", close it`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts
    .filter((part) => part !== undefined && part !== false && part !== "")
    .join(", ");

/** What a list taking another's place adds and takes off: `add tags "vip"`, `take off tags "new"`. */
export const moves = (
  what: string,
  had: readonly string[],
  then: readonly string[]
) => {
  const added = then.filter((one) => !had.includes(one));
  const gone = had.filter((one) => !then.includes(one));
  return [
    ...(added.length === 0
      ? []
      : [`add ${what}${added.map(whole).join(", ")}`]),
    ...(gone.length === 0
      ? []
      : [`take off ${what}${gone.map(whole).join(", ")}`]),
  ];
};

/**
 * What a field that held several values is set to: what that adds and takes off, or, for a value that is
 * no list, what goes for it.
 */
export const inPlaceOf = (
  had: readonly string[],
  then: readonly string[] | null | undefined,
  shown: string
) => {
  if (then === undefined) {
    return `${shown} in place of ${had.map(whole).join(", ")}`;
  }
  const told = moves("", had, then ?? []);
  return told.length === 0 ? "as it is" : told.join(", ");
};

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";
