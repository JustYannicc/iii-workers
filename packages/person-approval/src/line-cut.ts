// Where a text is cut that a line shows by its start: between characters, and never inside an address,
// whose start can read as another one (`login.example.com` of `login.example.com.example.org`). How a
// text is written out, and what stands behind it, is the worker's.
const characters = new Intl.Segmenter("en", { granularity: "grapheme" });

/** How a line writes a whole text out: in quotes, with what nobody sees by its number. */
export type Whole = (words: string) => string;

/** How much room one character of a name gets at most: any emoji takes less. */
const MOST_OF_ONE = 64;

/**
 * The first character of a name, also where it takes more than `most`, such as an emoji made of several:
 * without it nobody could tell what is meant. Of one letter under hundreds of accents its start.
 */
const firstOf = (character: string, most: number, whole: Whole) => {
  if (whole(`${character}…`).length <= MOST_OF_ONE) {
    return character;
  }
  let start = "";
  for (const [point] of character.matchAll(/./gsu)) {
    if (start !== "" && whole(`${start}${point}…`).length > most) {
      break;
    }
    start += point;
  }
  return start;
};

/**
 * As much of a text as fits in `most` characters as `whole` writes it, with the `…` behind it, cut between
 * characters; undefined for one that has room whole. Of a name (`isName`) its first character is always there,
 * so it can take more: a line without room for that is none.
 */
export const fittingStart = (
  words: string,
  most: number,
  whole: Whole,
  isName = false
) => {
  // A name can be shown in fewer characters than it has, but never in half as many (`quotedName`).
  const room = isName ? 2 * most : most;
  if (words.length <= room && whole(words).length <= most) {
    return;
  }
  let start = "";
  // One more than fits, so a long text is not taken apart to its end.
  const read = isName ? Math.max(room, MOST_OF_ONE) + 1 : room + 1;
  for (const { segment } of characters.segment(words.slice(0, read))) {
    if (whole(`${start}${segment}…`).length > most) {
      return isName && start === "" ? firstOf(segment, most, whole) : start;
    }
    start += segment;
  }
  return start;
};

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

const startOf = (
  words: string,
  most: number,
  whole: Whole,
  isName: boolean,
  isFirstKept = isName
) => {
  const start = fittingStart(words, most, whole, isFirstKept);
  if (start === undefined) {
    return;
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

/**
 * The start of a text for a line that shows no more than `most` characters of it as `whole` writes it, the
 * `…` that belongs behind it counted; undefined for one that has room whole. It never ends inside an
 * address, so it can be empty. `isFirstKept` is for a title: its first character is there however much room it
 * takes, as in `startOfName`.
 */
export const startOfText = (
  words: string,
  most: number,
  whole: Whole,
  isFirstKept = false
) => startOf(words, most, whole, false, isFirstKept);

/**
 * The same of a name or a title. One that begins with a word that only may be a host
 * (`report.final.pdf`) is cut inside it, since nobody could tell without it what is meant.
 */
export const startOfName = (words: string, most: number, whole: Whole) =>
  startOf(words, most, whole, true);

/**
 * The words of a link that has some, `[words](` and `[words|`: they are no link of their own. Only
 * where a link does follow, so none is left out of the count.
 */
const WORDS_OF_A_LINK =
  /\[[^[\]]*\]\((?=[\w+.-]+:\/\/)|\[[^[\]|]*\|(?=[\w+.-]+:\/\/)/gu;

/**
 * That links stand in the part of a text nobody is shown: `a link follows`, `3 links follow`; undefined
 * where none does. A host or a mail address without `://` is not counted.
 */
export const linksFollow = (rest: string) => {
  const links = rest
    .replaceAll(WORDS_OF_A_LINK, " ")
    .split(/[\s"<>()[\]|]+/u)
    .filter((word) => linkIn(word) !== undefined).length;
  if (links === 0) {
    return;
  }
  return links === 1 ? "a link follows" : `${links} links follow`;
};
