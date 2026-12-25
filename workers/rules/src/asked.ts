// What an agent gave a function, to tell its own words when the function hands them back. Letters
// are compared side by side, so text cut into pieces or spelled with escapes is still found.
import { domainToUnicode } from "node:url";

import { addressesIn, decoded, lettersOf } from "./addresses.ts";
import { siteOf } from "./ledger.ts";

/** An agent that gave a function more than this has named every site and every word there is. */
const MOST_ASKED = 5000;
/**
 * A plain word, which can be looked for in what was given. Everything else has more than one
 * spelling, and counts: escapes that make no text, a host's name in its coded form, other scripts,
 * and runs of signs too long to stand between two words of an ordinary address.
 */
const PIECES =
  /%(?:[0-9A-Fa-f]{2})?|xn--[a-z\d-]+|[^\p{ASCII}]+|(?<word>[A-Za-z\d]+)|[^\P{ASCII}A-Za-z\d%]{3,}/gu;
const FOREIGN = /^[^\p{ASCII}]/u;
const NUMBERS = /^[\d.]+$|^\[/u;

export class Asked {
  readonly #letters: string;
  readonly #sites: ReadonlySet<string>;
  /** Answers repeat themselves: each site and word is looked for once. */
  readonly #named = new Map<string, boolean>();
  readonly #given = new Map<string, boolean>();

  /** Signs of other scripts it gave, those it may have written in an escape among them. */
  readonly #foreign: number;

  constructor(text = "") {
    this.#letters = lettersOf(text);
    this.#foreign =
      this.#letters.length > MOST_ASKED
        ? Number.POSITIVE_INFINITY
        : decoded(text).replaceAll(/[^\P{ASCII}%&\\]/gu, "").length;
    this.#sites = new Set(addressesIn(text).map(({ host }) => siteOf(host)));
  }

  /** Whether the agent named the site of `host`, however it spelled it. */
  #names(host: string): boolean {
    if (this.#letters === "") {
      return false;
    }
    const site = siteOf(host);
    const known = this.#named.get(site);
    if (known !== undefined) {
      return known;
    }
    const isNamed =
      this.#letters.length > MOST_ASKED ||
      // A number can be written in many ways, and few pages go by one.
      NUMBERS.test(site) ||
      this.#sites.has(site) ||
      [site, domainToUnicode(site)].some((name) =>
        name
          .split(".")
          .every((label) => this.#letters.includes(lettersOf(label)))
      );
    this.#named.set(site, isNamed);
    return isNamed;
  }

  #gave(word: string): boolean {
    if (this.#letters.length > MOST_ASKED) {
      return true;
    }
    const known = this.#given.get(word);
    if (known !== undefined) {
      return known;
    }
    const isGiven = this.#letters.includes(lettersOf(word));
    this.#given.set(word, isGiven);
    return isGiven;
  }

  /**
   * What of `made`, new in an address of `host` that an answer holds, may be the agent's own
   * coming back: nothing on a site it did not name; else all but the plain words it did not give,
   * and of other scripts no more than it gave in them.
   */
  ownIn(made: string, host: string): string {
    if (!this.#names(host)) {
      return "";
    }
    let left = this.#foreign;
    const own: string[] = [];
    // Where a word is left out another stands for it, or two numbers beside it would read as one.
    let isCut = false;
    for (const [piece, word] of made.matchAll(PIECES)) {
      let kept = piece;
      if (word !== undefined) {
        kept = this.#gave(word) ? word : "";
      } else if (FOREIGN.test(piece)) {
        kept = piece.slice(0, left);
        left -= kept.length;
      }
      if (kept !== "") {
        own.push(...(isCut && own.length > 0 ? ["x", kept] : [kept]));
      }
      isCut = kept === "";
    }
    return own.join(" ");
  }
}
