// What counts as a link here, read as `new URL` and whatever opens one read it, and what this worker
// does about them: a link has its host written in when it is saved, a run puts none together from
// parts in what it shows the person, and a model's own answer carries none.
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

/** What may be a host, with its port and the first character of what follows it. */
const MAY_BE_HOST = /[\p{L}\p{N}_.。．｡-]+(?::\d+)?[/?#]?/gu;
const FOLLOWED = /[/?#]$/u;
const PORT_AND_MORE = /(?::\d+)?[/?#]?$/u;
const DOT = /[.。．｡]/u;
const DOTS = /[.。．｡]/gu;
const ONLY_DIGITS = /^\d+$/u;
/** What a host may end in: no name of one letter, so `U.S.A.` is none. */
const LAST_NAME = /^\p{L}[\p{L}\p{N}-]/u;

/** How a text can be a host with room for a message: in what follows it, or in a name before it. */
const roomIn = (text: string): "after" | "before" | undefined => {
  const names = text
    .replace(PORT_AND_MORE, "")
    .split(DOT)
    .filter((name) => name !== "");
  if (LAST_NAME.test(names.at(-1) ?? "") && names.length > 2) {
    return "before";
  }
  const isHost =
    names.length === 2
      ? LAST_NAME.test(names[1] ?? "")
      : names.length === 4 && names.every((name) => ONLY_DIGITS.test(name));
  return isHost && FOLLOWED.test(text) ? "after" : undefined;
};

/** A mail address with nothing after it: a tap on one opens a mail to write, and sends nothing. */
const MAIL = /^[^\s@/\\:?#]+@[\p{L}\p{N}.-]+$/u;
const AROUND = /^["'`<>()[\]{}|,;*.!?:]+|["'`<>()[\]{}|,;*.!?:]+$/gu;
const isMail = (word: string): boolean =>
  MAIL.test(word.replaceAll(AROUND, ""));

/** Whether a word holds a link with its scheme, or its two slashes, written out. */
const hasScheme = (word: string): boolean =>
  word.includes("://") ||
  SCHEME.test(word) ||
  word.split(ENDS_LINK).some((part) => isLink(part));

const holdsLink = (word: string): boolean =>
  hasScheme(word) ||
  (!isMail(word) &&
    (word.match(MAY_BE_HOST) ?? []).some((text) => roomIn(text) !== undefined));

const WORD = /\S+/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
/** A text that ends inside a link after its host, so that nothing put behind it changes the host. */
const PAST_HOST =
  /(?:^|["'`<>()[\]{}|,;*:=])(?:https?:\/\/)?[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+(?::\d+)?[/?#][^"'`<>()[\]{}|,;*\\]*$/iu;

/** Whether what a run put into a word only goes on with the link that is written before it. */
const goesOn = (parts: readonly Piece[]): boolean => {
  const [first, ...rest] = parts;
  return (
    first?.isWritten === true &&
    PAST_HOST.test(first.text) &&
    !rest
      .map(({ text }) => text)
      .join("")
      .split(ENDS_LINK)
      .slice(1)
      .some(holdsLink)
  );
};

/** One word of a filled text, with a space between its parts where together they make a link. */
const wordOf = (parts: readonly Piece[]): string => {
  const word = parts.map(({ text }) => text).join("");
  const put = parts.filter(({ isWritten }) => !isWritten).length;
  const isJoined =
    put > 1 ||
    (put === 1 &&
      parts.some(
        ({ isWritten, text }) => isWritten && LETTER_OR_DIGIT.test(text)
      ));
  return isJoined && holdsLink(word) && !goesOn(parts)
    ? parts.map(({ text }) => text).join(" ")
    : word;
};

/**
 * Joins the parts of a text a person is shown. A link in it has its host written in the automation or
 * comes whole from one place: one that only comes about where parts meet is kept apart by spaces.
 * Otherwise a stranger's link that ends in `?d=`, in front of something private, would carry it off with a tap,
 * or with none where a chat looks at links for a preview.
 */
export const apart: Join = (pieces) => {
  let filled = "";
  let word: Piece[] = [];
  const endWord = () => {
    filled += wordOf(word);
    word = [];
  };
  for (const { isWritten, text } of pieces) {
    for (const part of text.split(/(?<blank>\s+)/u)) {
      if (/^\s/u.test(part)) {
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

const withoutLink = (word: string): string => {
  if (hasScheme(word)) {
    return "(link removed)";
  }
  // A bare host may as well be `Node.js/React` or `report.v2.pdf`: nothing of it is lost.
  return isMail(word)
    ? word
    : word.replaceAll(MAY_BE_HOST, (text) => {
        const room = roomIn(text);
        if (room === "before") {
          return text.replaceAll(DOTS, "$& ").replace(/ $/u, "");
        }
        return room === "after"
          ? `${text.slice(0, -1)} ${text.slice(-1)}`
          : text;
      });
};

/**
 * A model's answer without links. A text from a stranger can have a model write what it read into a
 * link: whoever opens it, or a chat that looks at it for a preview, hands that over.
 */
export const withoutLinks = (text: string): string =>
  text.replaceAll(WORD, withoutLink);
