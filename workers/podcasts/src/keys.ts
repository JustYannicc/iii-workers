// What in a private feed's address could be the listener's key, and finding it in what the feed
// says. A part that is plainly no word is found wherever it stands, in any case. One that could be a
// word is found only whole and in the address's own case: a key is written as it is, while a show
// kept at /freakonomics is called Freakonomics.
import { namesKey, plainly, splitHost } from "./addresses.ts";
import type { Address } from "./fetch-feed.ts";

/** A word, a name written as OneWord, or a short number, as an address is mostly made of. */
const PIECE = String.raw`(?:\p{Ll}{1,15}|\p{Lu}\p{Ll}{0,14}|\p{Lu}{1,15}|\p{Lu}?\p{Ll}{2,14}(?:\p{Lu}\p{Ll}{2,14}){1,3}|\p{Lo}{1,15}|\d{1,6})`;
const WORDY = new RegExp(`^${PIECE}(?:[-_.+ ]${PIECE})*$`, "u");
const isWord = (text: string) => WORDY.test(text);
/** What joins a key to the words beside it: show-KEY.xml, token=KEY, name:KEY. */
const JOINS = /[-_;=:,+.~ ]/u;
/** A word this long in a path is mostly a show's name, and can be a key of letters alone. */
const LONG_WORD = 12;
/** What is no word and this long is the key, and the words beside it are only names. */
const SURELY_KEY = 12;

/** A part of an address, and whether the address itself calls it a key or a password. */
interface Part {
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
  return [
    ...fields,
    ...[...url.pathname.split("/"), username].map((part): Part => ({
      named: false,
      text: part,
    })),
    { named: true, text: password },
  ];
};

const piecesOf = ({ named, text }: Part) =>
  plainly(text)
    .split(JOINS)
    .map((piece): Part => ({ named, text: piece }));

const isOpaque = ({ named, text }: Part) =>
  text.length >= (named ? 4 : 5) && !isWord(plainly(text));

/** A part without its ending, and what stands around a colon or in a list: ;token=KEY. */
const endless = ({ named, text }: Part) =>
  plainly(text)
    .split(/[.:~,;=]/u)
    .map((piece): Part => ({ named, text: piece }));

const isLong = ({ text }: Part) => plainly(text).length >= LONG_WORD;

/** The parts of one address that could be its key: those that are no word, and those that may be. */
const keysIn = (address: Address) => {
  const parts = partsOf(address);
  const pieces = parts.flatMap(piecesOf);
  const opaque = [...parts, ...pieces].filter(isOpaque);
  const said = pieces.some(
    (piece) =>
      isOpaque(piece) && (piece.named || piece.text.length >= SURELY_KEY)
  );
  const words = [
    ...parts.filter(({ named }) => named),
    // With a plainer key beside them, the other words are only names.
    ...(said
      ? []
      : [
          ...parts.filter(isLong),
          // hgfdsaqwertz.xml, and not the words of /international-news.
          ...parts.flatMap(endless).filter(isLong),
          ...parts
            .filter((part) => part.named && isOpaque(part))
            .flatMap(piecesOf),
        ]),
  ].filter(({ text }) => text.length >= 4 && isWord(plainly(text)));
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
    .flatMap((each) => [each, ...(each.former ?? [])])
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

type Kind = "digit" | "lower" | "upper";
const kindOf = (character: string): Kind => {
  if (character <= "9") {
    return "digit";
  }
  return character <= "Z" ? "upper" : "lower";
};

/** Changes between letters and digits, or between cases, past which no word or name goes. */
const MOST_CHANGES = 5;
/** S01E02, or E03 of a range: no part of a key. */
const EPISODE = /^(?:s\d{1,3})?e\d{1,4}$/iu;

/**
 * Whether a text looks like a key by itself, whosever it is: a long number, or letters, digits and
 * cases in turn. TheBestShowEver changes its case after whole words, and is a name.
 */
const looksLikeKey = (text: string) => {
  let changes = 0;
  let before: Kind | undefined;
  let run = 0;
  const pieces = text.split(/[^A-Za-z0-9]/u);
  for (const character of pieces
    .filter((piece) => !EPISODE.test(piece))
    .join("")) {
    const kind = kindOf(character);
    if (kind === before) {
      run += 1;
      continue;
    }
    const startsWord =
      (before === "upper" && kind === "lower") ||
      (before === "lower" && kind === "upper" && run >= 3);
    changes += before === undefined || startsWord ? 0 : 1;
    before = kind;
    run = 1;
  }
  return changes >= MOST_CHANGES || /\d{10}/u.test(text);
};

/** Keys are written in these. Scripts without spaces write a date and its sentence in one. */
const TOKEN = /[A-Za-z0-9][\w+=%~-]{9,}/gu;

/**
 * A private feed's text without its key: what its addresses hold of one, and whatever looks like a
 * key by itself, since a feed can print one that none of the addresses known here has.
 */
export const withoutKeys = (text: string, keys: RegExp) =>
  text
    .replaceAll(keys, "…")
    .replaceAll(TOKEN, (token) => (looksLikeKey(token) ? "…" : token));
