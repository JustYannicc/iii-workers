// What is odd about an address, in words: letters of another alphabet, signs of none, a host that is
// written otherwise than it reads, and one that leads elsewhere than it seems to. How a line says it is in
// `line-address.ts`.
import { inLetters } from "./host-letters.ts";
import { quotedName, SHOWN } from "./line-words.ts";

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
  // Most have none, and taking words apart is what costs time.
  if (PLAIN.test(words)) {
    return [];
  }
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
export const WEB =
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

export interface Read {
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

const readAnew = (address: string): Read => {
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

/** How many answers are kept: those of the longest lists of people, and far less than a worker has room for. */
const KEPT = 10_000;
const kept = new Map<string, Read>();

/** The same, read once for each address: a line asks for it many times over. */
export const readAddress = (address: string): Read => {
  const before = kept.get(address);
  if (before !== undefined) {
    return before;
  }
  const read = readAnew(address);
  // One longer than any line is seldom asked for again, and would take the room of many.
  if (address.length <= SHOWN) {
    if (kept.size >= KEPT) {
      kept.clear();
    }
    kept.set(address, read);
  }
  return read;
};
