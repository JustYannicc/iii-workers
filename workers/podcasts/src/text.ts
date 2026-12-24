// Text as it is kept and shown: without its markup, no longer than it should be, and, for a private
// feed, without anything that could be the listener's key.
import { siteOf } from "./addresses.ts";

/** An address of any scheme, as notes and podcast apps write them. */
const ADDRESS = /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s<>")\]]+/giu;
/** One written without its scheme, as people do: www.example.com/feed?token=1. */
const BARE =
  /\b(?:[a-z0-9-]{1,63}\.){1,6}[a-z]{2,24}(?::\d{1,5})?[/?][^\s<>")\]]*/giu;

const siteIn = (address: string) =>
  /^https?:/iu.test(address) && URL.canParse(address)
    ? siteOf(address)
    : "a link";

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
    .replaceAll(BARE, (address) => siteIn(`https://${address}`));

/** A text kept from when its feed was public, as a private feed's is kept. */
export const hidden = (text: string, keys: RegExp) =>
  sitesOnly(text.replaceAll(keys, "…"));

/**
 * What a feed or a list says, as it is kept. `keys` finds what in a private feed's address could be
 * the key (keysOf), and is undefined for a public one. They are taken out before anything is cut, so no part
 * of one is left; then every address, since those in a private feed often carry a key of their own.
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
    text = sitesOnly(text.replaceAll(keys, "…").slice(0, most * 4));
  }
  // The database worker does not answer half a character.
  return cut(text, most).toWellFormed();
};
