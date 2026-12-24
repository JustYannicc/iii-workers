// Text as it is kept and shown: without its markup, no longer than it should be, and, for a private
// feed, without anything that could be the listener's key.
import { parse } from "tldts";

import { siteOf } from "./addresses.ts";
import { withoutKeys } from "./keys.ts";

/**
 * Where an address is over, in a character class. Scripts written without spaces go on right after
 * it, and hardly an address has them unencoded.
 */
const OVER = String.raw`\s<>"\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF`;
/** What an address goes on with; a bracket only when it is closed again, as in Episode(1).mp3. */
const REST = String.raw`(?:[^${OVER}()[\]]|\([^${OVER}()[\]]*\)|\[[^${OVER}()[\]]*\])`;
/** An address of any scheme, as notes and podcast apps write them. */
const ADDRESS = new RegExp(
  String.raw`\b[a-z][a-z0-9+.-]{1,20}:\/\/${REST}+`,
  "giu"
);
/** One written without its scheme, as people do: www.example.com/feed?token=1. */
const BARE = new RegExp(
  String.raw`(?<![a-z0-9-])((?:[a-z0-9-]{1,63}\.){1,6}[a-z]{2,24})(?::\d{1,5})?[/?]${REST}*`,
  "giu"
);
/** What is left of an address cut short by a stray bracket: ?token=1. */
const FIELD = new RegExp(String.raw`[?&][\w.-]{1,40}=[^${OVER}&]+`, "gu");
/** What ends a sentence around an address, rather than the address. */
const ENDS = ".,;:!?'";

const siteIn = (address: string) => {
  let end = address.length;
  while (end > 0 && ENDS.includes(address.charAt(end - 1))) {
    end -= 1;
  }
  const site =
    /^https?:/iu.test(address) && URL.canParse(address)
      ? siteOf(address)
      : "a link";
  return `${site}${address.slice(end)}`;
};

/** The start of a text, at the end of a word when one is near, and never inside a character. */
const cut = (text: string, most: number) => {
  if (text.length <= most) {
    return text;
  }
  const start = text.slice(0, most);
  const space = Math.max(start.lastIndexOf(" "), start.lastIndexOf("\n"));
  const end = space > most - 100 ? space : most;
  return start.slice(0, end).replace(/[\uD800-\uDBFF]$/u, "");
};

/** Every address in a text as the name of its site. */
const sitesOnly = (text: string) =>
  text
    .replaceAll(ADDRESS, siteIn)
    .replaceAll(BARE, (address, host: string) =>
      // Node.js/React and Mr.Smith/Jones are no addresses: no site is under .js.
      parse(host).isIcann === true ? siteIn(`https://${address}`) : address
    )
    .replaceAll(FIELD, "");

/** A text kept from when its feed was public, as a private feed's is kept. */
export const hidden = (text: string, keys: RegExp) =>
  sitesOnly(withoutKeys(text, keys));

/**
 * What a feed or a list says, as it is kept. `keys` finds what in a private feed's address could be
 * the key (keysOf), and is undefined for a public one. It is taken out before anything is cut, so no
 * part of one is left; then every address, since those in a private feed often carry a key of their own.
 */
export const plain = (
  value: string | undefined,
  most: number,
  keys: RegExp | undefined
) => {
  let text = (value ?? "")
    .replaceAll(/<(?:br|\/p|\/li|\/div)\b[^<>]*>/giu, "\n")
    .replaceAll(/<[^<>]*>/gu, "")
    .replaceAll(/[^\S\n]+/gu, " ")
    .replaceAll(/ ?\n[ \n]*/gu, "\n")
    .trim();
  if (keys !== undefined) {
    text = sitesOnly(withoutKeys(text, keys).slice(0, most * 4));
  }
  // The database worker does not answer half a character.
  return cut(text, most).toWellFormed();
};

/** A feed's title, or its site when no word of one is left. */
export const titled = (title: string, address: string) =>
  /[\p{L}\p{N}]/u.test(title) ? title : siteOf(address);
