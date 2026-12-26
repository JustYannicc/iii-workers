// What the Google workers' lines and messages share beside `person-approval/line`.
import {
  address,
  approvalLine,
  cut,
  exact,
  line,
  nothing,
  shown,
} from "person-approval/line";
import type { ActsFor, Said } from "person-approval/line";

/** The pieces one after the other, with something else than a comma between them. */
export const between = (pieces: readonly Said[], separator: Said): Said => {
  let all = nothing;
  for (const [at, piece] of pieces.entries()) {
    all = at === 0 ? piece : line`${all}${separator}${piece}`;
  }
  return all;
};

/**
 * How much of an address a line says (`shown`), the fullest first. Every wording is tried with one before
 * any with the next, so what is odd about an address is not left out where a shorter wording has room.
 */
const ADDRESSES = ["all", "once", "few"] as const;

/** Of ways to say a call, the clearest first, the first that the person is shown whole. */
export const clearest = (ways: readonly Said[]): Said => {
  for (const addresses of ADDRESSES) {
    const way = ways.find((each) => shown(each, { addresses }) !== undefined);
    if (way !== undefined) {
      return way;
    }
  }
  return ways.at(-1) ?? nothing;
};

/** A text cut so short that it says too little of what it names. */
const CUT_SHORT = /"[^"]{0,22}…"/u;

/** A line with a long wording and a short one that says the same: the wording is cut before the texts are. */
export const inWords = (
  says: (isAmple: boolean) => Said,
  actsFor: ActsFor
): Said => {
  const long = approvalLine(says(true), actsFor);
  const short = approvalLine(says(false), actsFor);
  for (const addresses of ADDRESSES) {
    const read = shown(long, { addresses });
    if (read !== undefined && !CUT_SHORT.test(read)) {
      return long;
    }
    if (shown(short, { addresses }) !== undefined) {
      return short;
    }
  }
  return short;
};

/** The address a text starts with, to the end of its host, after a space, a bracket or a quote too. */
const FIRST_LINK = /^[^\p{L}\p{N}]*https?:\/\/[^\s/?#]+/iu;
/** A text cut before its first letter. */
const CUT_AWAY = /"[^\p{L}\p{N}"]*…"/u;

/**
 * A line with a text the person has to recognise, such as a comment that goes for good. It is cut, but
 * a cut never ends inside a host, so of one that starts with a link nothing may be left: then the line
 * has that address whole, up to its host.
 */
export const knownBy = (words: string, says: (text: Said) => Said): Said => {
  const short = says(cut(words));
  const [link] = FIRST_LINK.exec(words) ?? [];
  return link !== undefined && CUT_AWAY.test(shown(short) ?? "")
    ? says(exact(`${link}…`))
    : short;
};

/** Whom a file is shared with, as the workers that leave it to google-drive name them. */
export const withWhom = ({
  domain,
  email = domain,
}: {
  readonly domain?: string | undefined;
  readonly email?: string | undefined;
}): Said => (email === undefined ? line`anyone with the link` : address(email));

/** A field's name for a message, when it is one: anything else a caller wrote is not repeated. */
export const fieldName = (name: string) =>
  /^[a-z][a-z0-9_]{0,40}$/iu.test(name) ? name : "of that name";

/** The most of a text a call names a thing by, in characters, and the least of a longer one. */
export const ENOUGH = 200;
const AT_LEAST = 150;

/**
 * Whether `given` is how `text` begins, and enough of it to tell the person which one it is: the
 * whole of a short text. A longer one may be cut a little sooner, between two characters, since half
 * of one cannot be sent.
 */
export const begins = (text: string, given: string) =>
  text.length <= ENOUGH
    ? given === text
    : given.length >= AT_LEAST && text.startsWith(given);
