// An address in the line: a mail address, a host or a web address, by which the person judges who gets
// something or where it goes. It stands as the call has it, and behind it, in words, what in it is no
// plain letter and which host it leads to where that is another than the one to be read:
// `"ada@exämple.com" (with ä)`. The words stand outside the quotes, where nothing a caller wrote can.
import { inLetters } from "./host-letters.ts";
import {
  bareWords,
  joined,
  quotedName,
  said,
  SHOWN,
  verbatim,
} from "./line-words.ts";
import type { Said } from "./line-words.ts";

/** Everything a plain keyboard has. */
const PLAIN = /^[\u0020-\u007E]*$/u;
/** What nobody sees: the quotes hold it by its number already. */
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;
/** A plain letter with a sign to it, or one of those next to them in a language written in them. */
const RELATED = /^(?:[a-z]|[ßæœøðþđłħ])\p{M}*$/iu;

/**
 * Alphabets by the word a person knows them by. The letters of those written from right to left are not
 * said by themselves: they would turn the words around them.
 */
const ALPHABETS: readonly {
  readonly has: RegExp;
  readonly isTurning?: true;
  readonly word: string;
}[] = [
  { has: /\p{Script=Cyrillic}/u, word: "CYRILLIC" },
  { has: /\p{Script=Greek}/u, word: "GREEK" },
  { has: /\p{Script=Armenian}/u, word: "ARMENIAN" },
  { has: /\p{Script=Georgian}/u, word: "GEORGIAN" },
  { has: /\p{Script=Cherokee}/u, word: "CHEROKEE" },
  { has: /\p{Script=Hebrew}/u, isTurning: true, word: "HEBREW" },
  { has: /\p{Script=Arabic}/u, isTurning: true, word: "ARABIC" },
  { has: /\p{Script=Han}/u, word: "CHINESE" },
  { has: /[\p{Script=Hiragana}\p{Script=Katakana}]/u, word: "JAPANESE" },
  { has: /\p{Script=Hangul}/u, word: "KOREAN" },
  { has: /\p{Script=Thai}/u, word: "THAI" },
  { has: /\p{Script=Devanagari}/u, word: "DEVANAGARI" },
];

const isRelated = (letter: string) => RELATED.test(letter.normalize("NFD"));

/** How many letters of a kind are said one by one. */
const FEW = 3;
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

const numberOf = (letter: string) =>
  `U+${(letter.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;
/** A letter no alphabet above has by its number, as tables of letters give it: `U+2044`. */
const byNumber = (letter: string) =>
  Array.from(letter, (each) => (PLAIN.test(each) ? "" : numberOf(each))).filter(
    (each) => each !== ""
  );

const listed = (letters: readonly string[]) => {
  const more = letters.length - FEW;
  return `${letters.slice(0, FEW).join(" ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/**
 * What of some words is no plain letter: `CYRILLIC а`, `with ü`. In capitals what is of another alphabet
 * or of none, small what is a plain letter with a sign to it, as in many real names.
 */
const lettersSaid = (words: string): readonly string[] => {
  const odd = new Set<string>();
  for (const { segment } of characters.segment(
    words.normalize("NFC").replaceAll(UNSEEN, "")
  )) {
    if (!PLAIN.test(segment)) {
      odd.add(segment);
    }
  }
  const letters = [...odd];
  const isOf = ({ has }: (typeof ALPHABETS)[number]) =>
    letters.filter((letter) => has.test(letter));
  const alphabets = ALPHABETS.flatMap((alphabet) => {
    const those = isOf(alphabet);
    if (those.length === 0) {
      return [];
    }
    return those.length > FEW || alphabet.isTurning === true
      ? [`${alphabet.word} LETTERS`]
      : [`${alphabet.word} ${those.join(" ")}`];
  });
  const others = letters.filter(
    (letter) => !ALPHABETS.some(({ has }) => has.test(letter))
  );
  const related = others.filter(isRelated);
  const numbers = others
    .filter((letter) => !isRelated(letter))
    .flatMap(byNumber);
  return [
    ...alphabets,
    ...(numbers.length === 0 ? [] : [listed(numbers)]),
    ...(related.length === 0 ? [] : [`with ${listed(related)}`]),
  ];
};

/** A web address up to its path, and whether a backslash or missing slashes leave it to the reader. */
const WEB =
  /^[\p{Cc} ]*(?:ftp|https?|wss?):(?<slashes>[/\\]*)(?<place>[^/\\?#]*)(?<slash>\\?)/iu;

/** The host some words name, in its letters; undefined where a browser would find none. */
const hostIn = (place: string) => {
  const address = `https://${place}`;
  return URL.canParse(address)
    ? inLetters(new URL(address).hostname)
    : undefined;
};

/** That a host reads otherwise than it is written; nothing where it does not. */
const readsAs = (written: string, host: string) =>
  written.normalize("NFC").toLowerCase() === host
    ? []
    : [`READS AS ${quotedName(host)}`];

const NOWHERE = "NO HOST ANYBODY CAN READ";

const webSaid = ({
  place,
  slashes,
  slash,
}: {
  readonly place: string;
  readonly slashes: string;
  readonly slash: string;
}) => {
  if (slashes !== "//" || slash !== "") {
    return ["CAN BE READ IN TWO WAYS", ...lettersSaid(place)];
  }
  const host = hostIn(place);
  if (host === undefined) {
    return [NOWHERE, ...lettersSaid(place)];
  }
  const leads = place.includes("@")
    ? [`GOES TO ${quotedName(host)}`]
    : readsAs(place.replace(/:\d*$/u, ""), host);
  return [...leads, ...lettersSaid(host)];
};

/** What the person has to know of an address beside its letters as they stand; none for a plain one. */
const oddIn = (address: string): readonly string[] => {
  const { place, slash, slashes } = WEB.exec(address)?.groups ?? {};
  if (place !== undefined && slashes !== undefined && slash !== undefined) {
    return webSaid({ place, slash, slashes });
  }
  const at = address.lastIndexOf("@");
  const whom = address.slice(0, Math.max(at, 0));
  // Without an @ it is a host, and what may follow one.
  const written =
    at === -1 ? address.replace(/[/?#].*$/su, "") : address.slice(at + 1);
  const host = /[\s\\/?#@%]/u.test(written) ? undefined : hostIn(written);
  return host === undefined
    ? [NOWHERE, ...lettersSaid(address)]
    : [
        ...readsAs(written.replace(/:\d*$/u, ""), host),
        ...lettersSaid(`${whom}${host}`),
      ];
};

/** What is said small: that a plain letter has a sign to it. */
const isSmall = (odd: string) => odd.startsWith("with ");
const inBrackets = (odd: readonly string[]) =>
  odd.length === 0 ? "" : ` (${odd.join(", ")})`;
// One longer than the whole line has no room anywhere: it is not read.
const oddOf = (address: string) =>
  address.length > SHOWN ? [] : oddIn(address);

/** What stands behind an address, with the blank before it; empty for a plain one. */
export const markOf = (address: string) => inBrackets(oddOf(address));

/** Whether `address` says anything about one. */
export const isOddAddress = (address: string) => markOf(address) !== "";

/** Whether there is more to say of an address than a small note. */
export const isLoud = (address: string) =>
  oddOf(address).some((odd) => !isSmall(odd));

/**
 * What `address` says, as words, for a line that a worker still puts together itself. `addressedInFew` is
 * for one that has no room otherwise: it leaves out that a plain letter has a sign to it, and no more.
 */
export const addressed = (address: string) =>
  `${quotedName(address)}${markOf(address)}`;
export const addressedInFew = (address: string) =>
  `${quotedName(address)}${inBrackets(oddOf(address).filter((odd) => !isSmall(odd)))}`;

/**
 * An address the person judges by, never shortened: a mail address, a host or a web address. A plain one
 * reads as `exact` has it. Behind any other stands what is odd about it: letters of another alphabet
 * (`CYRILLIC а`), signs of none by their number, a plain letter with a sign to it (`with ü`), what its
 * host reads as where the call writes that otherwise (`READS AS "exämple.com"`), and where it leads when
 * another name stands before its host (`GOES TO "evil.example"`).
 *
 * Where a line has no room at all otherwise, the small note of a letter with a sign to it goes; what is in
 * capitals never does.
 *
 * It says nothing of a lookalike in plain letters, such as `rn` for `m`. Not for a name: that of a person
 * may have any letters, and `exact` or `cut` says it without a word.
 */
export const address = (words: string): Said => {
  const [all, few] = [addressed(words), addressedInFew(words)];
  return said(({ noNotes }) => (noNotes === true ? few : all));
};

/** The same without quotes where nothing about it is odd, as `bare` has it: `38 at example.com`. */
export const bareAddress = (words: string): Said =>
  markOf(words) === "" ? verbatim(bareWords(words)) : address(words);

/** Every address, none left out or shortened, each as `address` has it. */
export const addressList = (addresses: readonly string[]): Said =>
  joined(addresses.map(address));
