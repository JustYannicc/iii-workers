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
/**
 * What nobody sees, and what no font has a sign for (private use, not assigned). The quotes hold most of
 * the first by their number, but none of the second.
 */
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}]/gu;
/** A plain letter with a sign to it, or one of those next to them in a language written in them. */
const RELATED = /^(?:[a-z]|[ßæœøðþđłħ])\p{M}*$/iu;

/**
 * The letters that are only noted, in small words that go where a line has no room: those people know from
 * ordinary names. These two are the whole list. Any other letter stands in capitals and never goes, since it is
 * there to be taken for a plain one more often than in a name.
 *
 * In a host only the first counts. A stroke through a letter, or something small beneath it, is easily
 * missed there (`paypał.com`, `façebook.com`), and the host decides where something goes, so no letter
 * with either is in the first. Some rarer ones are not either (ā, ė, ĺ). Before the @ all of them are
 * part of a person's name.
 */
const KNOWN = new Set("àáâãäåæèéêëìíîïñòóôõöœßùúûüýÿăćčďěğľńňőŕřśšťůűźżž");
const KNOWN_IN_NAMES = new Set("øđłħðþçąęėįųūāēīōşșțģķĺļņ");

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
/** What no alphabet above has by its number, as tables of letters give it: `U+2044`. */
const byNumber = (letter: string) =>
  Array.from(letter, (each) => (PLAIN.test(each) ? "" : numberOf(each))).filter(
    (each) => each !== ""
  );

/** The letters of some words that no plain keyboard has, each once. */
const oddLetters = (words: string) => {
  const odd = new Set<string>();
  for (const { segment } of characters.segment(
    words.normalize("NFC").replaceAll(UNSEEN, "")
  )) {
    if (!PLAIN.test(segment)) {
      odd.add(segment);
    }
  }
  return [...odd];
};

const listed = (letters: readonly string[]) => {
  const more = letters.length - FEW;
  return `${letters.slice(0, FEW).join(" ")}${more > 0 ? ` and ${more} more` : ""}`;
};

const severalOf = (what: string, letters: readonly string[]) =>
  letters.length === 0
    ? []
    : [`${what}${letters.length === 1 ? "" : "S"} ${listed(letters)}`];

/**
 * What of an address is no plain letter: `CYRILLIC а`, `ODD LETTER ọ`, `with ü`. In capitals what is of
 * another alphabet, of none or not seen, small what people know from ordinary names. `name` is what stands
 * before the @.
 */
const lettersSaid = (host: string, name = ""): readonly string[] => {
  const inHost = oddLetters(host);
  const letters = [...new Set([...oddLetters(name), ...inHost])];
  const isNoted = (letter: string) => {
    const small = letter.toLowerCase();
    return (
      KNOWN.has(small) ||
      (KNOWN_IN_NAMES.has(small) && !inHost.includes(letter))
    );
  };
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
  const noted = others.filter(isNoted);
  const related = others.filter(
    (letter) => isRelated(letter) && !isNoted(letter)
  );
  const numbers = [
    ...new Set([
      ...Array.from(`${name}${host}`.matchAll(UNSEEN), ([sign]) =>
        byNumber(sign)
      ).flat(),
      ...others.filter((letter) => !isRelated(letter)).flatMap(byNumber),
    ]),
  ];
  return [
    ...alphabets,
    ...severalOf("ODD LETTER", related),
    ...severalOf("ODD SIGN", numbers),
    ...(noted.length === 0 ? [] : [`with ${listed(noted)}`]),
  ];
};

/** A web address up to its path, and whether a backslash or missing slashes leave it to the reader. */
const WEB =
  /^(?<before>[\p{Cc} ]*(?:(?:ftp|https?|wss?):|[a-z][a-z\d+.-]*:(?=\/\/))(?<slashes>[/\\]*))(?<place>[^/\\?#]*)(?<slash>\\?)/iu;

/** The host some words name, as a browser sends it and in its letters; undefined where it finds none. */
const hostIn = (place: string) => {
  const address = `https://${place}`;
  if (!URL.canParse(address)) {
    return;
  }
  const { hostname } = new URL(address);
  const letters = inLetters(hostname);
  return letters === undefined ? undefined : { hostname, letters };
};

const NOWHERE = "LEADS NOWHERE";

interface Read {
  /**
   * The same address with its host in its letters, where the call has it in the form browsers send
   * (`xn--…`) and nothing else about where it leads is odd.
   */
  readonly inLetters?: string;
  /** What the person has to know beside the letters as they stand; none for a plain one. */
  readonly odd: readonly string[];
}

/** What is odd about a host, `written` as the call has it between what stands `before` and `after` it. */
const hostRead = ({
  after = "",
  before,
  name = "",
  written,
}: {
  readonly after?: string;
  readonly before: string;
  readonly name?: string;
  readonly written: string;
}): Read => {
  const [host = "", port = ""] = written.split(/(?=:\d*$)/u);
  const read = hostIn(written);
  if (read === undefined) {
    return { odd: [NOWHERE, ...lettersSaid(written, name)] };
  }
  const { hostname, letters } = read;
  const ofLetters = lettersSaid(letters, name);
  if (host.normalize("NFC").toLowerCase() === letters) {
    return { odd: ofLetters };
  }
  const odd = [`READS AS ${quotedName(letters)}`, ...ofLetters];
  return host.toLowerCase() === hostname
    ? { inLetters: `${before}${letters}${port}${after}`, odd }
    : { odd };
};

const webRead = (
  address: string,
  {
    before,
    place,
    slash,
    slashes,
  }: Readonly<Record<"before" | "place" | "slash" | "slashes", string>>
): Read => {
  if (slashes !== "//" || slash !== "") {
    return { odd: ["CAN BE READ IN TWO WAYS", ...lettersSaid(place)] };
  }
  const leads = place.includes("@") ? hostIn(place) : undefined;
  return leads === undefined
    ? hostRead({
        after: address.slice(before.length + place.length),
        before,
        written: place,
      })
    : {
        odd: [
          `GOES TO ${quotedName(leads.letters)}`,
          ...lettersSaid(leads.letters),
        ],
      };
};

/** The most of an address that is read for what is odd about it: many times what any line has room for. */
const MOST_READ = 20 * SHOWN;

const readAddress = (address: string): Read => {
  const web = WEB.exec(address);
  // Of a web address the path does not decide where one arrives, however long it is.
  if ((web?.[0] ?? address).length > MOST_READ) {
    return { odd: ["TOO LONG TO READ"] };
  }
  const { before, place, slash, slashes } = web?.groups ?? {};
  if (
    before !== undefined &&
    place !== undefined &&
    slashes !== undefined &&
    slash !== undefined
  ) {
    return webRead(address, { before, place, slash, slashes });
  }
  const at = address.lastIndexOf("@") + 1;
  const name = address.slice(0, Math.max(at - 1, 0));
  // Without an @ it is a host, and what may follow one.
  const written =
    at === 0 ? address.replace(/[/?#].*$/su, "") : address.slice(at);
  return /[\s\\/?#@%]/u.test(written)
    ? { odd: [NOWHERE, ...lettersSaid(address)] }
    : hostRead({
        after: address.slice(at + written.length),
        before: address.slice(0, at),
        name,
        written,
      });
};

/** What is said small: that a plain letter has a sign to it. */
const isSmall = (odd: string) => odd.startsWith("with ");
const inBrackets = (odd: readonly string[]) =>
  odd.length === 0 ? "" : ` (${odd.join(", ")})`;

/** What stands behind an address, with the blank before it; empty for a plain one. */
export const markOf = (address: string) => inBrackets(readAddress(address).odd);

/** Whether `address` says anything about one. */
export const isOddAddress = (address: string) => markOf(address) !== "";

/** Whether there is more to say of an address than a small note. */
export const isLoud = (address: string) =>
  readAddress(address).odd.some((odd) => !isSmall(odd));

/**
 * What `address` says, as words, for a line that a worker still puts together itself. Where one has no room
 * for that, `addressedOnce` says a host the call has as `xn--…` once, in its letters, not in both forms,
 * and where it has none for that either, `addressedInFew` leaves out the small note too. What is in
 * capitals about the letters stands in all three.
 */
export const addressed = (address: string) =>
  `${quotedName(address)}${markOf(address)}`;
export const addressedOnce = (address: string) =>
  addressed(readAddress(address).inLetters ?? address);
export const addressedInFew = (address: string) => {
  const once = readAddress(address).inLetters ?? address;
  return `${quotedName(once)}${inBrackets(readAddress(once).odd.filter((odd) => !isSmall(odd)))}`;
};
/** The three, the fullest first: the order in which a line tries them. */
export const ADDRESSED = [addressed, addressedOnce, addressedInFew] as const;

/**
 * An address the person judges by, never shortened: a mail address, a host or a web address. A plain one
 * reads as `exact` has it. Behind any other stands what is odd about it: letters of another alphabet
 * (`CYRILLIC а`), those few people know (`ODD LETTER ọ`), signs of no alphabet and what nobody sees by
 * their number (`ODD SIGN U+2044`), letters known from ordinary names (`with ü`), what its host reads as
 * where the call writes that otherwise (`READS AS "exämple.com"`), and where it leads when another name
 * stands before its host (`GOES TO "evil.example"`).
 *
 * Where a line has no room at all otherwise, a host in both forms is said once, in its letters, and then
 * the small note of letters such as ü goes. What is in capitals about the letters never does.
 *
 * It says nothing of a lookalike in plain letters, such as `rn` for `m`. Not for a name: that of a person
 * may have any letters, and `exact` or `cut` says it without a word.
 */
export const address = (words: string): Said => {
  const says = {
    all: addressed(words),
    few: addressedInFew(words),
    once: addressedOnce(words),
  };
  return said(({ addresses = "all" }) => says[addresses]);
};

/** The same without quotes where nothing about it is odd, as `bare` has it: `38 at example.com`. */
export const bareAddress = (words: string): Said =>
  markOf(words) === "" ? verbatim(bareWords(words)) : address(words);

/** Every address, none left out or shortened, each as `address` has it. */
export const addressList = (addresses: readonly string[]): Said =>
  joined(addresses.map(address));
