// An address in the line: a mail address, a host or a web address, by which the person judges who gets
// something or where it goes. It stands as the call has it, and behind it, in words, what in it is no
// plain letter and which host it leads to where that is another than the one to be read:
// `"ada@exämple.com" (with ä)`. The words stand outside the quotes, where nothing a caller wrote can.
import {
  bareWords,
  joined,
  quotedName,
  said,
  startedName,
  verbatim,
} from "./line-words.ts";
import type { Said } from "./line-words.ts";
import { readAddress, WEB } from "./odd-address.ts";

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

/** A web address up to the end of its host, or all of any other: what is never cut. */
const upToHost = (link: string) => WEB.exec(link)?.[0] ?? link;
/** The same with the sign that ends the host, so nobody takes it for one that goes on. */
const pastHost = (link: string) => {
  const host = upToHost(link);
  return `${host}${/^[/?#]/u.exec(link.slice(host.length))?.[0] ?? ""}`;
};
/**
 * A link whose path may be long and matters less than where it leads: cut like `cut`, but never before the
 * end of its host and the sign behind it, with what `address` has behind it. An address that is no web
 * address stands whole.
 */
export const cutAddress = (link: string): Said =>
  said(({ addresses = "all", most }) => {
    const text =
      addresses === "all" ? link : (readAddress(link).inLetters ?? link);
    // As it is shown, and the sign that it goes on.
    const least = quotedName(pastHost(text)).length + 1;
    const start = startedName(text, Math.max(most, least));
    // What is odd is in what is never cut, so it is the same however much of the path there is.
    const { odd } = readAddress(upToHost(text));
    const words =
      addresses === "few" ? odd.filter((each) => !isSmall(each)) : odd;
    return `${start ?? quotedName(text)}${inBrackets(words)}`;
  });

/** The same without quotes where nothing about it is odd, as `bare` has it: `38 at example.com`. */
export const bareAddress = (words: string): Said =>
  markOf(words) === "" ? verbatim(bareWords(words)) : address(words);

/** Every address, none left out or shortened, each as `address` has it. */
export const addressList = (addresses: readonly string[]): Said =>
  joined(addresses.map(address));
