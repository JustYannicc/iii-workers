// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
import { addressed, addressedInFew, addressedOnce } from "person-approval/line";

import { textAt } from "./given.ts";
import type { Given } from "./given.ts";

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

/** Several texts, each whole: people, addresses. */
export const wholeList = (words: readonly string[]) =>
  words.map(whole).join(", ");

/** What ends a link in a text, and what ends any other address too. */
const AFTER_A_LINK = /[\s"<>]/u;
const AFTER_A_WORD = /[\s"'<>()[\]|,;]/u;
const IN_A_SCHEME = /[\w+.-]/u;
const SCHEME_END = "://";
/** A link up to its path: the start of its host can read as another one. */
const TO_THE_PATH = /^[^/]*:\/\/[^\s/?#]*[/?#]/u;
/**
 * What a host is written with, half of a rare character among it, so a port, a quote or Markdown's
 * signs end one.
 */
const IN_A_HOST =
  /[\p{L}\p{M}\p{N}\p{Cs}\p{Default_Ignorable_Code_Point}\-_.\uFF0E]/u;
/** The full stop of a Chinese sentence, which parts a host too where Latin letters stand beside it. */
const FULL_STOP = /[\u3002\uFF61]/u;
const LATIN = /[a-z\d]/iu;
const DOTS = /[.\u3002\uFF0E\uFF61]/u;
const FOUR_NUMBERS = /^\d+(?:\.\d+){3}$/u;
/** How far behind a cut a word is read: a host is no longer. */
const READ_ON = 300;

/** Where a link starts in `word`; undefined where there is none. Read once, however long the word is. */
const linkIn = (word: string) => {
  const end = word.indexOf(SCHEME_END);
  let from = end;
  while (from > 0 && IN_A_SCHEME.test(word[from - 1] ?? "")) {
    from -= 1;
  }
  return end === -1 || from === end ? undefined : from;
};

/** What stands in `words` around `at` as long as `isPart` says so, and where it starts. */
const around = (
  words: string,
  at: number,
  isPart: (index: number) => boolean
) => {
  let from = at;
  while (from > 0 && isPart(from - 1)) {
    from -= 1;
  }
  const end = Math.min(words.length, at + READ_ON);
  let to = at;
  while (to < end && isPart(to)) {
    to += 1;
  }
  return { from, word: words.slice(from, to) };
};

/** The word of `words` around `at`, between two of `ends`, and where it starts. */
const wordAround = (words: string, at: number, ends: RegExp) =>
  around(words, at, (index) => !ends.test(words[index] ?? ""));

/** What may be a host around `at`: `example.com` of `**example.com:8443**`. */
const hostAround = (words: string, at: number) =>
  around(words, at, (index) => {
    const sign = words[index] ?? "";
    return (
      IN_A_HOST.test(sign) ||
      (FULL_STOP.test(sign) &&
        (LATIN.test(words[index - 1] ?? "") ||
          LATIN.test(words[index + 1] ?? "")))
    );
  });

/** Whether a word reads as a host: `example.com` and `192.0.2.10` do, `3.5` and `roof.` do not. */
const isLikeAHost = (word: string) => {
  const host = word.replace(/[-_.\u3002\uFF0E\uFF61]+$/u, "");
  const parts = host.split(DOTS);
  return (
    FOUR_NUMBERS.test(host) ||
    (/\p{L}/u.test(parts.at(-1) ?? "") &&
      parts.slice(0, -1).some((part) => part !== ""))
  );
};

/**
 * How much of `words` stands before a cut at `at` that falls inside no address: before a link or a
 * mail address, whose start can read as another one, or before a host. Where nothing stood before a
 * link it is cut behind its host. A name that only may be a host (`report.final.pdf`) is cut as any
 * other word where it stands first: without it nobody could tell what is meant.
 */
const beforeAnAddress = (words: string, at: number, isName: boolean) => {
  const { from, word } = wordAround(words, at, AFTER_A_LINK);
  const link = linkIn(word);
  if (link !== undefined && at > from + link) {
    const start = from + link;
    const [host = ""] = TO_THE_PATH.exec(word.slice(link)) ?? [];
    const isAlone = words.slice(0, start).trim() === "";
    return isAlone && host !== "" && at >= start + host.length
      ? start + host.length
      : start;
  }
  const plain = wordAround(words, at, AFTER_A_WORD);
  if (plain.from < at && plain.word.includes("@")) {
    return plain.from;
  }
  const host = hostAround(words, at);
  const isKept = isName && host.from === 0;
  return host.from < at && !isKept && isLikeAHost(host.word) ? host.from : at;
};

/**
 * The start of a text that takes more than `most` characters as shown, cut between characters and
 * never inside an address; undefined for one that has room whole.
 */
const startOf = (words: string, most: number, isName: boolean) => {
  if (words.length <= most && whole(words).length <= most) {
    return;
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  for (const { segment } of characters.segment(words.slice(0, most + 1))) {
    if (whole(`${start}${segment}…`).length > most) {
      break;
    }
    start += segment;
  }
  const at = beforeAnAddress(words, start.length, isName);
  // What leads up to an address, such as a bracket, says nothing without it.
  return at === start.length
    ? start.replace(/\s*[([{|<]+$/u, "")
    : words
        .slice(0, at)
        .replace(/(?:\/\/|\\\\)$/u, "")
        .replace(/[\s([{|<*_~`\u2018\u201C\u201E\u00AB]+$/u, "");
};

/** The start of a name in quotes, at most `most` characters as shown, never cut inside an address. */
export const quoted = (words: string, most: number) => {
  const start = startOf(words, most, true);
  return whole(start === undefined ? words : `${start}…`);
};

/**
 * The words of a link that has some, `[words](` and `[words|`: they are no link of their own. Only
 * where a link does follow, so none is left out of the count.
 */
const WORDS_OF_A_LINK =
  /\[[^[\]]*\]\((?=[\w+.-]+:\/\/)|\[[^[\]|]*\|(?=[\w+.-]+:\/\/)/gu;

/** How many links stand in a part of a text nobody is shown. */
const linksIn = (rest: string) => {
  const links = rest
    .replaceAll(WORDS_OF_A_LINK, " ")
    .split(/[\s"<>()[\]|]+/u)
    .filter((word) => linkIn(word) !== undefined).length;
  if (links === 0) {
    return "";
  }
  return links === 1 ? ", a link follows" : `, ${links} links follow`;
};

/** How much of a long id tells two things of one name apart. */
const END = 6;
const NUMBER = /^\d+$/u;

/** An id beside a name: a number or a short one whole, the end of a long one, as in `…7d4ef5`. */
export const shownId = (id: string) =>
  id.length <= END || NUMBER.test(id) ? id : `…${id.slice(-END)}`;

/**
 * A long text, cut where it can be seen, with how long it is and whether links follow; a short one
 * whole.
 */
export const cut = (words: string, most: number) => {
  const start = startOf(words, most, false);
  return start === undefined
    ? whole(words)
    : `${whole(`${start}…`)} (${words.length} characters${linksIn(words.slice(start.length))})`;
};

/** What a call changes, only what was given: `name to "Home", due "2027-01-05"`. */
export const listing = (...parts: readonly (string | false | undefined)[]) =>
  parts.filter((part) => part !== undefined && part !== false).join(", ");

/** What the gate shows of a line. */
export const SHOWN = 256;

/** The two shortest a text of a line gets. */
const SHORT = 12;
const LEAST = 10;
/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, SHORT, LEAST] as const;

/** In what words an address stands where the texts of a line are at their shortest. */
const SHORT_OF_ROOM = new Map([
  [SHORT, addressedOnce],
  [LEAST, addressedInFew],
]);
/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (address: string, most: number) =>
  (SHORT_OF_ROOM.get(most) ?? addressed)(address);

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/** Whose account a call acts for and on which site, each name whole: another may begin the same. */
const actingAs = (given: Given) => {
  const account = textAt(given, "account");
  const site = textAt(given, "site");
  const as =
    account === undefined ? "default account" : `account ${whole(account)}`;
  return site === undefined ? as : `${as} on ${whole(site)}`;
};

/**
 * The line a person approves: what the call does, then whose account it is. Its texts are shortened
 * until it fits; one that never does is handed back as it is, for `isShown` to refuse.
 */
export const fitted = (says: (most: number) => string, given: Given) => {
  const lines = LENGTHS.map((most) => `${says(most)}. As ${actingAs(given)}`);
  return lines.find(isShown) ?? lines.at(-1) ?? "";
};
