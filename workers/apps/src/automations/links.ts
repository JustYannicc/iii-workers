// What counts as a link here, read as `new URL` and whatever opens one read it, and the two things
// this worker does about them: a link is only saved with its host written in, and a model's own
// answer carries none.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { isList, isObject } from "./values.ts";
import { saysOpened } from "./where.ts";

/** One slash, backslashes or none after the scheme reach a host as well as two slashes do. */
export const LINK =
  /^(?:(?:https?|wss?|ftp):|[/\\]{2}|[a-z][a-z0-9+.-]*:\/\/)/iu;

/** As it is read when it is opened: no line breaks or tabs in it, nothing unseen before it. */
const cleaned = (text: string) =>
  text.replaceAll(/[\t\n\r]/gu, "").replace(/^[\p{Cc} ]+/u, "");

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

/**
 * Whether a value holds a link whose host is not all written in: a run could make another place of it
 * than the one a person read. In a message that is each word; what a call opens is read whole.
 */
export const hasHalfLink = (value: Schema.Json, isOpened = false): boolean => {
  if (Predicate.isString(value)) {
    const marked = value.replaceAll(MARK, "").replaceAll(PLACEHOLDER, MARK);
    return (
      (isOpened && hasOpenHost(marked)) ||
      marked.split(/\s+/u).some(hasOpenHost)
    );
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

const NO_SLASHES = /(?:https?|wss?|ftp):/iu;
/** What may be a host, with its port and the first character of what follows it. */
const MAY_BE_HOST = /[\p{L}\p{N}_.。．｡-]+(?::\d+)?[/?#]?/gu;
const FOLLOWED = /[/?#]$/u;
const PORT_AND_MORE = /(?::\d+)?[/?#]?$/u;
const DOT = /[.。．｡]/u;
const ONLY_DIGITS = /^\d+$/u;
const LETTER_FIRST = /^\p{L}/u;

/** A host with something after it, or one of three names and more: both have room for a message. */
const hasRoom = (text: string): boolean => {
  const isFollowed = FOLLOWED.test(text);
  const names = text
    .replace(PORT_AND_MORE, "")
    .split(DOT)
    .filter((name) => name !== "");
  if (LETTER_FIRST.test(names.at(-1) ?? "")) {
    return names.length > 2 || (names.length === 2 && isFollowed);
  }
  return (
    isFollowed &&
    names.length === 4 &&
    names.every((name) => ONLY_DIGITS.test(name))
  );
};

const holdsLink = (word: string): boolean =>
  word.includes("://") ||
  NO_SLASHES.test(word) ||
  isLink(word) ||
  (word.match(MAY_BE_HOST) ?? []).some(hasRoom);

const WORD = /\S+/gu;

/**
 * A model's answer without links. A text from a stranger can have a model write what it read into a
 * link: whoever opens it, or a chat that looks at it for a preview, hands that over.
 */
export const withoutLinks = (text: string): string =>
  text.replaceAll(WORD, (word) => (holdsLink(word) ? "(link removed)" : word));
