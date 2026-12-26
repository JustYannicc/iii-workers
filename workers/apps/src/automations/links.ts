// What counts as a link here, read as `new URL` and whatever opens one read it, and what this worker
// does about them: a link has its host written in when it is saved, a run puts none together from
// parts in what it shows the person, and a model's own answer carries none. The last two know no
// list of what a link looks like: what may be one is taken for one.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { isList, isObject } from "./values.ts";
import type { Join, Piece } from "./values.ts";
import { saysOpened } from "./where.ts";

/** One slash, backslashes or none after the scheme reach a host as well as two slashes do. */
export const LINK =
  /^(?:(?:https?|wss?|ftp):|[/\\]{2}|[a-z][a-z0-9+.-]*:\/\/)/iu;

/** As it is read when it is opened: no line breaks or tabs in it, nothing unseen or blank before it. */
const cleaned = (text: string) =>
  text.replaceAll(/[\t\n\r]/gu, "").replace(/^[\p{Cc}\s]+/u, "");

export const isLink = (text: string): boolean => LINK.test(cleaned(text));

const PLACEHOLDER = /\{\{[^{}]*\}\}/gu;
/** Stands for a placeholder while a text is split; both are for private use and in no real text. */
const MARK = "\uE000";
/** The scheme and the slashes of a link; a scheme may be all placeholder. */
const START =
  /^(?:(?:https?|wss?|ftp):[/\\]*|[a-z][a-z0-9+.-]*:\/\/[/\\]*|:?[/\\]{2,})/iu;

/** Whether a placeholder stands anywhere before the path of the link that `marked` is, if it is one. */
const hasOpenHost = (marked: string): boolean => {
  const link = cleaned(marked);
  const first = link.indexOf(MARK);
  if (first === -1) {
    return false;
  }
  const start = START.exec(link.replaceAll(MARK, ""))?.[0].length;
  if (start === undefined) {
    return false;
  }
  // The marks before the end of the start are counted along to find the same place in `link`.
  let at = 0;
  for (let seen = 0; seen < start; at += 1) {
    seen += link[at] === MARK ? 0 : 1;
  }
  const path = link.slice(at).search(/[/?#\\]/u);
  return first < (path === -1 ? link.length : at + path);
};

/** What ends a link in a text, as a chat reads it. */
const ENDS_LINK = /["'`<>()[\]{}|,;*]/u;
const SCHEME = /(?:https?|wss?|ftp):/iu;

const startsHalf = (marked: string): boolean =>
  marked.split(/\s+/u).some((word) =>
    // Whole for a scheme with a placeholder in it, and from the scheme on for one behind other characters.
    [word, ...word.split(ENDS_LINK)].some((part) => {
      const at = part.search(SCHEME);
      return hasOpenHost(part) || (at > 0 && hasOpenHost(part.slice(at)));
    })
  );

/**
 * Whether a value holds a link whose host is not all written in: a run could make another place of it
 * than the one a person read. It is said when an automation is saved, so that it can be put right;
 * what holds whatever is written is `apart`, for each text a run fills.
 */
export const hasHalfLink = (value: Schema.Json, isOpened = false): boolean => {
  if (Predicate.isString(value)) {
    const marked = value.replaceAll(MARK, "").replaceAll(PLACEHOLDER, MARK);
    return (isOpened && hasOpenHost(marked)) || startsHalf(marked);
  }
  if (isList(value)) {
    return value.some((item) => hasHalfLink(item, isOpened));
  }
  return (
    isObject(value) &&
    Object.entries(value).some(([name, item]) =>
      hasHalfLink(item, isOpened || saysOpened(name))
    )
  );
};

/** As whatever opens a link reads it: other forms of a letter as the letter, nothing unseen in it. */
const plain = (word: string) =>
  word.normalize("NFKC").replaceAll(/\p{Cf}/gu, "");

const ADDRESS_IN_NUMBERS = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/u;
/** A scheme, a slash, or a dot with anything but a digit behind it: no link is without one. */
const MAY_LINK = /https?:|[/\\。]|\.(?!\d|$)/iu;

const NAME_FIRST = /[a-z0-9]:/iu;
const MORE_BEHIND = /[?&;]\S/u;

/** Whether a word can be a link of a message or an app, with room for what to say: `sms:…?body=…`. */
const mayWrite = (read: string): boolean => {
  const at = read.search(NAME_FIRST);
  return at !== -1 && MORE_BEHIND.test(read.slice(at + 2));
};

/** Whether a word can be no link, however it is read. It says no to many that are none. */
const isNoLink = (word: string): boolean => {
  const read = plain(word);
  return (
    !MAY_LINK.test(read) && !ADDRESS_IN_NUMBERS.test(read) && !mayWrite(read)
  );
};

/** A written link past its host, at the end of a text. */
const PAST_HOST =
  /https?:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?\/[\w.~%&=+/:@?#!$-]*$/u;
/** What may stand right in front of a link, so that every reader has it start there. */
const OPENS_LINK = /(?:^|["'<>()[\],;])$/u;
/** What goes on with a link: nothing that ends it for one reader and not for another. */
const GOES_ON = /^[\w.~%&=+/:@?#!$-]*$/u;
const SLASHES = "://";
const MAY_END = /\/\/|[?!.-]{2}/u;
const CLOSES = /^["'<>()[\],;|.!?]*$/u;

/**
 * Whether what a run put into a word only goes on with the link that is written before it. Every
 * such link is one that the line a person confirms names: `writtenLinks` in `describe-save.ts`.
 */
const goesOn = (parts: readonly Piece[]): boolean => {
  const [first, ...rest] = parts;
  const at = first?.isWritten === true ? first.text.search(PAST_HOST) : -1;
  if (first === undefined || at === -1) {
    return false;
  }
  const last = rest.at(-1);
  const inside =
    last?.isWritten === true && CLOSES.test(last.text)
      ? rest.slice(0, -1)
      : rest;
  const behind = inside.map(({ text }) => text).join("");
  const before = first.text.slice(0, at);
  return (
    OPENS_LINK.test(before) &&
    isNoLink(before) &&
    !NAME_FIRST.test(before) &&
    GOES_ON.test(behind) &&
    !MAY_END.test(`${first.text.slice(at).replace(SLASHES, "")}${behind}`)
  );
};

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/**
 * U+FEFF is a blank to JavaScript, and nothing at all to what reads a link. A thousand at most in one
 * go: a run of millions is more than the regex engine's stack holds.
 */
const BLANKS = /(?<blank>[^\S\uFEFF]{1,1000})/u;
const BLANK_FIRST = /^[^\S\uFEFF]/u;
const WORD = /[\S\uFEFF]+/gu;

/** One word of a filled text, with a space between its parts where together they may be a link. */
const wordOf = (parts: readonly Piece[]): string => {
  const word = parts.map(({ text }) => text).join("");
  const put = parts.filter(({ isWritten }) => !isWritten).length;
  const isJoined =
    put > 1 ||
    (put === 1 &&
      parts.some(
        ({ isWritten, text }) => isWritten && LETTER_OR_DIGIT.test(text)
      ));
  return !isJoined || isNoLink(word) || goesOn(parts)
    ? word
    : parts.map(({ text }) => text).join(" ");
};

/**
 * Joins the parts of a text a person is shown. A link in it comes whole from one place, or goes on
 * after an `https` address that is written in the automation, host and slash; parts that may make
 * any other are kept apart by spaces. Otherwise a stranger's link that ends in `?d=`, in front of
 * something private, would carry it off with a tap, or with none where a chat looks at links for a
 * preview.
 */
export const apart: Join = (pieces) => {
  let filled = "";
  let word: Piece[] = [];
  const endWord = () => {
    filled += wordOf(word);
    word = [];
  };
  for (const { isWritten, text } of pieces) {
    for (const part of text.split(BLANKS)) {
      if (BLANK_FIRST.test(part)) {
        endWord();
        filled += part;
      } else if (part !== "") {
        word.push({ isWritten, text: part });
      }
    }
  }
  endWord();
  return filled;
};

const AROUND = new Set("\"'`<>()[]{}|,;*.!?:");

/** A word without the marks around it. Not one pattern: that takes minutes for many marks inside. */
const bareOf = (word: string): string => {
  let start = 0;
  let end = word.length;
  while (start < end && AROUND.has(word[start] ?? "")) {
    start += 1;
  }
  while (end > start && AROUND.has(word[end - 1] ?? "")) {
    end -= 1;
  }
  return word.slice(start, end);
};

/** A name with one dot, such as a file's or a site's, has no room; it may stand behind `site:`. */
const ONE_DOT = /^(?:[\p{L}_-]+:)?[\p{L}\p{N}_-]+\.[\p{L}\p{N}-]+$/u;
/**
 * Nor has a mail address, or one behind `from:`, with one dot at most on each side: with more, some
 * reader takes a part of it for a site, as what follows `--` in its domain.
 */
const MAIL =
  /^["'<(]*(?:[A-Za-z]+:)?[A-Za-z0-9](?:[\w+-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[\w+-]*[A-Za-z0-9])?)?@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?[>"'),;.!?:]*$/u;
/** The dots of a host: not those of a number, of `U.S.A.` or at the end of a sentence. */
const HOST_DOT = /。|\.(?!\p{L}(?:\.|$)|[\d\s\p{P}]|$)/gu;

const withoutLink = (word: string): string => {
  const read = plain(word);
  if (read.includes("//") || read.includes("\\") || SCHEME.test(read)) {
    return "(link removed)";
  }
  if (ONE_DOT.test(bareOf(read)) || MAIL.test(word)) {
    return word;
  }
  const spaced = mayWrite(read) ? read.replaceAll(":", ": ") : read;
  const isAddress = ADDRESS_IN_NUMBERS.test(read) && /[/?#]/u.test(read);
  const apartNow = spaced.replaceAll(isAddress ? /[.。]/gu : HOST_DOT, "$& ");
  // A bare host may as well be `Node.js/React` or `report.v2.pdf`: nothing of it is lost.
  return apartNow === read ? word : apartNow;
};

/**
 * A model's answer without links. A text from a stranger can have a model write what it read into a
 * link: whoever opens it, or a chat that looks at it for a preview, hands that over.
 */
export const withoutLinks = (text: string): string =>
  text.replaceAll(WORD, withoutLink);
