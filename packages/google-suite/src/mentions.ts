// The people a comment names by address, whom Google tells, for the line the person approving it reads.
import { Schema } from "effect";

import { whole } from "./words.ts";

/** An address as Google writes one: what can stand in a domain ends it, so two are never read as one. */
const ADDRESS = /[^\s@＠﹫<>()[\]",;:]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/gu;
/** A sign that may be an address's, in another width too: something stands on both sides of it. */
const SIGN = /(?<=\S)[@＠﹫](?=\S)/gu;

const addressesIn = (text: string) => text.match(ADDRESS) ?? [];

/** The addresses in a text, each whole and once. */
export const naming = (text: string) => {
  const named = [...new Set(addressesIn(text))].map(whole);
  return named.length === 0 ? "" : `, naming ${named.join(", ")}`;
};

/**
 * Refuses a text with an address the line would not name. Counted apart from how the addresses are
 * found, so one that is missed there is seen here.
 */
export const allNamed = Schema.makeFilter(
  (text: string) =>
    addressesIn(text).length === (text.match(SIGN) ?? []).length ||
    "it may name somebody the person approving it would not read: write each address as name@example.com with a space on both sides, and put a space before any other @"
);
