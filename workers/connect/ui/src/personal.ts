// What on the Connections page is a personal detail: an email address or a phone number, alone or
// inside a sentence. Everything the page covers goes by personalParts. The account list supplies plain logins.

/** What a personal detail is, as a screen reader says it. */
export type Personal = "email" | "name" | "phone number";

/** A piece of a text: a personal detail where it says what that is, else words anybody may read. */
export interface Part {
  readonly text: string;
  readonly what?: Personal;
}

/** A chat network's id of an account: its phone number, maybe the device, and where it is. */
const CHAT_ID = /\+?\d{7,15}(?::\d+)?@[a-z]+(?:\.[a-z]+)*/u;
// Not after an @, which starts a login such as @ada@example.com.
const EMAIL =
  /(?<![\p{L}\p{N}.@])[\p{L}\p{N}.!#$%&'*+/=?^_`{|}~-]+@(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}/u;
/** With its country: +41 79 000 00 01, +1 (555) 010-0199, 0041 79 000 00 01. */
const ABROAD =
  /(?<![\p{L}\p{N}.+-])(?:\+\d(?:[ \u00A0\u202F().\-/\u2011\u2013]{0,3}\d){7,14}|00[1-9]\d{0,2}(?:[ \u00A0\u202F().\u2011-]{1,2}\d{1,5}){2,6})(?![\p{L}\p{N}])/u;
/** Between two groups of a number written at home. */
const GAP = /[ \u00A0\u202F/\u2011-]/u;
/** After its area code: a space, or a dash or slash with or without spaces around it. */
const AFTER_AREA =
  /[ \u00A0\u202F]?[/\u2011\u2013-][ \u00A0\u202F]?|[ \u00A0\u202F]/u;
/**
 * As it is written at home: 079 000 00 01, 030 1234567, 030 / 1234567, (0)30 1234567, 06 12345678,
 * 02 9876 5432, 04131 12345, 06 12 34 56 78, (555) 010-0199. Bare digits, and groups without a
 * leading zero or brackets, are as likely an account's number.
 */
const AT_HOME = new RegExp(
  `(?<![\\p{L}\\p{N}.+-])(?:${[
    `(?:0|\\(0\\))\\d{2,4}(?:${AFTER_AREA.source})(?:\\d{2,5}(?:${GAP.source}\\d{2,5}){1,3}|\\d{6,8})`,
    `0[1-9]\\d{3}(?:${AFTER_AREA.source})\\d{5}`,
    `0[1-9](?:${AFTER_AREA.source})(?:\\d{7,8}|\\d{4}${GAP.source}\\d{4})`,
    "0\\d(?:[ \\u00A0\\u202F.]\\d{2}){4}",
    "\\(0?\\d{2,4}\\) ?\\d{3,4}(?:[ -]?\\d{2,4}){1,2}",
  ].join("|")})(?![\\p{L}\\p{N}-])`,
  "u"
);

const NUMBER = `${CHAT_ID.source}|${ABROAD.source}|${AT_HOME.source}`;
const HANDLE = /(?<![\p{L}\p{N}.@])@[\p{L}\p{N}_-]+(?:[.@:][\p{L}\p{N}_-]+)*/u;
const DETAIL = new RegExp(
  `(?<number>${NUMBER})|(?<handle>${HANDLE.source})|${EMAIL.source}`,
  "gu"
);

const detailsIn = (text: string): readonly Part[] => {
  const parts: Part[] = [];
  let read = 0;
  for (const found of text.matchAll(DETAIL)) {
    const [detail] = found;
    const kind = found.groups?.handle === undefined ? "email" : "name";
    parts.push(
      { text: text.slice(read, found.index) },
      {
        text: detail,
        what: found.groups?.number === undefined ? kind : "phone number",
      }
    );
    read = found.index + detail.length;
  }
  return [...parts, { text: text.slice(read) }];
};

const NONE: readonly string[] = [];

/**
 * What of a text is personal. `made`: names made from such a detail, which the text itself doesn't
 * show to be one (ada-example-com). `words`: those of them that count only as a word of their own,
 * since one made from a login can be as short as ada, which Canada holds. A login itself may contain punctuation.
 */
export const personalParts = (
  text: string,
  made: readonly string[] = NONE,
  words: readonly string[] = NONE
): readonly Part[] => {
  const [name, ...others] = made;
  if (name === undefined || name === "") {
    return detailsIn(text).filter((part) => part.text !== "");
  }
  const literal = name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const between = words.includes(name)
    ? new RegExp(`(?<![\\p{L}\\p{N}])${literal}(?![\\p{L}\\p{N}])`, "u")
    : name;
  return text
    .split(between)
    .flatMap((piece, index): readonly Part[] => [
      ...(index === 0 ? [] : [{ text: name, what: "name" as const }]),
      ...personalParts(piece, others, words),
    ]);
};

/** Whether a name is, or holds, a personal detail. */
export const isPersonal = (text: string): boolean =>
  personalParts(text).some(({ what }) => what !== undefined);

/** Whether it is one, and nothing beside it. */
export const isDetail = (text: string | undefined): text is string => {
  const [only, another] = personalParts(text ?? "");
  return (
    only?.what !== undefined && only.what !== "name" && another === undefined
  );
};

/** The shortest a name is cut to: labelFrom in src/keys.ts keeps 28 characters, Rename 32. */
const CUT = 27;

/** A text as connect makes a name of it: its letters and digits, with a dash between them. */
const slugged = (text: string): string =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");

/**
 * Whether a name was made from a detail, cut and numbered or not: connect's fixed one often is, and
 * so is an email typed in Rename.
 */
export const isMadeFrom = (name: string, detail: string): boolean => {
  const whole = slugged(detail);
  const fits =
    name !== "" &&
    (name === whole || (name.length >= CUT && whole.startsWith(name)));
  // A website's name can be numbered once more, after its app's account already was.
  const before = name.replace(/-\d+$/u, "");
  return fits || (before !== name && isMadeFrom(before, detail));
};

/** The same for a name somebody typed, which can hold it however it is written: Ada example.com app. */
export const holdsMadeFrom = (name: string, detail: string): boolean => {
  const made = slugged(detail);
  const slug = slugged(name);
  return (
    made !== "" &&
    (`-${slug}-`.includes(`-${made}-`) || isMadeFrom(slug, detail))
  );
};

/** What a detail is; a name that holds one among other words is called by the first. */
export const whatIs = (text: string): Personal =>
  personalParts(text).find(({ what }) => what !== undefined)?.what ?? "name";

/** Said once a name was changed: one that is covered from now on is not said back. */
export const renamedTo = (
  account: string,
  name: string,
  hidden = isPersonal(name)
): string =>
  hidden ? `${account} has its new name.` : `${account} is now called ${name}.`;

/**
 * Said once the name the person gave an account was taken off. `own`: what it goes by now, none for
 * its service's name. `live`: on a stream or a shared screen, without an email or a phone number.
 */
export const calledAgain = (
  account: string,
  own: string | undefined,
  live: boolean
): string => {
  if (own === undefined) {
    return `${account} goes by its service's name again.`;
  }
  return live
    ? `${account} goes by its ${whatIs(own)} again.`
    : `${account} goes by ${own} again.`;
};

/** A sentence that is said out loud, without what is personal in it. */
export const withoutPersonal = (text: string): string =>
  personalParts(text)
    .map(({ text: part, what }) =>
      what === undefined ? part : `a hidden ${what}`
    )
    .join("");
