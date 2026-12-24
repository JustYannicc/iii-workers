// What in a private feed's address could be the listener's key, and finding it in what the feed
// says. A part that is plainly no word is found wherever it stands, in any case. One that could be a
// word is found only whole and in the address's own case: a key is written as it is, while a show
// kept at /freakonomics is called Freakonomics.
import { namesKey, plainly, splitHost } from "./addresses.ts";
import type { Address } from "./fetch-feed.ts";

/** Words and short numbers, as a path is mostly made of. */
const WORDY =
  /^(?:\p{Ll}{1,15}|\p{Lu}\p{Ll}{0,14}|\p{Lo}{1,15}|\d{1,6})(?:[-_.+ ](?:\p{Ll}{1,15}|\p{Lu}\p{Ll}{0,14}|\p{Lo}{1,15}|\d{1,6}))*$/u;
/** A word this long in a path is mostly a show's name, and can be a key of letters alone. */
const LONG_WORD = 12;
/** What is no word and this long is the key, and the words beside it are only names. */
const SURELY_KEY = 12;

interface Part {
  /** Whether the address itself calls it a key, a password or a user. */
  readonly named: boolean;
  readonly text: string;
}

const partsOf = ({ password = "", url: text, username = "" }: Address) => {
  const url = new URL(text);
  const fields = url.search
    .slice(1)
    .split("&")
    .map((field): Part => {
      const [name = "", ...rest] = field.split("=");
      // A field without a value is one itself: ?KEY.
      return rest.length === 0
        ? { named: false, text: name }
        : { named: namesKey(name), text: rest.join("=") };
    });
  const path = url.pathname
    .split("/")
    .flatMap((part) => [part, ...part.split(/[.:~]/u)]);
  return [
    ...fields,
    ...[...path, username].map((part): Part => ({ named: false, text: part })),
    { named: true, text: password },
  ];
};

const isWord = ({ text }: Part) => WORDY.test(plainly(text));

/** The parts of one address that could be its key: those that are no word, and those that may be. */
const keysIn = (address: Address) => {
  const parts = partsOf(address).filter(({ text }) => text.length >= 4);
  const opaque = parts.filter(
    (part) => !isWord(part) && (part.named || part.text.length >= 5)
  );
  const said = opaque.some(
    ({ named, text }) => named || text.length >= SURELY_KEY
  );
  const words = parts.filter(
    (part) =>
      isWord(part) &&
      (part.named || (!said && plainly(part.text).length >= LONG_WORD))
  );
  return {
    opaque: [
      ...splitHost(new URL(address.url).hostname).hidden,
      ...opaque.map(({ text }) => text),
    ],
    words: words.map(({ text }) => text),
  };
};

/** A part of an address in each spelling it may turn up in elsewhere. */
const spellings = (part: string) => {
  const plain = plainly(part).toWellFormed();
  const spaced = plainly(part.replaceAll("+", " "));
  return [part, plain, spaced, encodeURIComponent(plain)];
};

const literally = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}/]/gu, String.raw`\$&`);

/** Any of these texts, the longest first. */
const anyOf = (parts: readonly string[]) =>
  `(?:${[...new Set(parts.flatMap(spellings))]
    .toSorted((a, b) => b.length - a.length)
    .map(literally)
    .join("|")})`;

const WORD_START = String.raw`(?:(?<![\p{L}\p{N}])|(?<=%[\dA-Fa-f]{2}))`;
const WORD_END = String.raw`(?![\p{L}\p{N}])`;

/**
 * Finds the key of a private feed, whichever address holds it: those it was read through, and those
 * it had before, which may still open it.
 */
export const keysOf = (addresses: readonly Address[]) => {
  const found = addresses
    .flatMap((each) => [each, ...(each.former ?? []).map((url) => ({ url }))])
    .map(keysIn);
  const opaque = found.flatMap((each) => each.opaque);
  const words = found.flatMap((each) => each.words);
  const either = [
    ...(opaque.length === 0 ? [] : [`(?i:${anyOf(opaque)})`]),
    ...(words.length === 0 ? [] : [`${WORD_START}${anyOf(words)}${WORD_END}`]),
  ];
  // Without either, what never matches: the feed's text still loses its addresses.
  return new RegExp(either.length === 0 ? "(?!)" : either.join("|"), "gu");
};
