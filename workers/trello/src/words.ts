// The line a person approves, and their words in it. The gate cuts a line at 256 characters, so a
// long text is shortened here, where it can be seen, and never pushes out what the call does. Who
// gets in, is taken off, is given something or is told is never shortened: two people may differ
// only in what would be left out.
import {
  address,
  atLength,
  cutAddress,
  firstShown,
  fittingStart,
  quotedName,
} from "person-approval/line";
import type { Whole } from "person-approval/line";

/** A name in quotes, whole, with all that nobody sees in it by its number (`quotedName`). */
export const whole = quotedName;

/**
 * A name or a title in quotes, or its start, at most `most` characters as shown, cut between characters.
 * For a text, such as a comment, `inQuotes` is `quotedText`.
 */
export const quoted = (
  words: string,
  most: number,
  inQuotes: Whole = whole
) => {
  // Of a name the first character is always there.
  let start = fittingStart(words, most, inQuotes, inQuotes === whole);
  if (start === undefined) {
    return inQuotes(words);
  }
  // A link is cut after its host or before it.
  if (/^[^\s/?#]/u.test(words.slice(start.length))) {
    start = start.replace(/https?:\/\/[^\s/?#]*$/iu, "");
  }
  return inQuotes(`${start}…`);
};

/** Which account a call acts for, its name whole: another of the person's may begin the same. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "default account" : `account ${whole(account)}`;

/** What the gate shows of a line. */
const SHOWN = 256;

/** The shortest a text of a line gets. */
const LEAST = 10;
/** How long each text of a line may be, the longest that fits first. */
const LENGTHS = [60, 45, 36, 30, 24, 20, 16, 12, LEAST] as const;

/** An address the person judges by, whole, with what is odd about it in words behind it. */
export const addressSaid = (words: string, most: number) =>
  atLength(address(words), most);
/** A name, and a password, before the host of a link. */
const NAMED = /^(?<scheme>https?:\/\/)[^/\\?#]*@/iu;
/**
 * The same of a link: where it leads. Its path may be cut, its scheme and host never are, since the start
 * of a host reads as another one. A name before an @ is no host and could pass for one, so only its place
 * is shown.
 */
export const linkSaid = (url: string, most: number) =>
  atLength(cutAddress(url.replace(NAMED, "$<scheme>…@")), most);

/** Whether the gate shows all of a line. */
export const isShown = (line: string) => line.length <= SHOWN;

/**
 * The line a person approves: what the call does, then whose account it is and the id it names. The
 * id says nothing to a person and is in the call, so it is left out before a text is shortened.
 */
export const fitted = (
  says: (most: number) => string,
  account: string | undefined,
  id: string
) => {
  const both = (most: number) => {
    const line = `${says(most)}. As ${asAccount(account)}`;
    return [`${line} (${id})`, line];
  };
  return firstShown([{ lengths: LENGTHS, says: both }]);
};
