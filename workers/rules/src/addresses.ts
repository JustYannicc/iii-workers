// Web addresses as text holds them: finding them, and reading them so that two spellings of one are
// the same. It reads text and keeps nothing.

/**
 * An address as compared: no scheme, no leading www., no dot after its host, not the one slash that
 * may end its path.
 */
export interface Address {
  /** Host and port, lowercase. */
  readonly host: string;
  readonly path: string;
  /** What follows the path: the query with its `?` and the fragment with its `#`. */
  readonly rest: string;
  /** A name or password before the host, which the site is sent too. */
  readonly user: string;
}

/** Nobody writes a longer one by hand, and browsers cut them. Reading one costs time for nothing. */
export const LONGEST_ADDRESS = 4000;

/** An address inside a longer text ends at a space, a quote, an angle or curly bracket. */
const IN_TEXT = /https?:\/\/[^\s"<>\\`|{}]+/giu;
/** One written without its scheme, such as example.com/faq. */
const BARE =
  /(?<![\w@/.:%-])(?:[a-z0-9-]{1,63}\.){1,8}[a-z]{2,24}(?:\/[^\s"<>\\`|{}]*)?/giu;
/** Signs an address may hold, but which more often close what stands around it. */
const MAY_END = /['()[\]*]/u;
const AFTER = new Set(".,;:!?)]*_'");

const trimmed = (raw: string) => {
  let end = raw.length;
  while (end > 0 && AFTER.has(raw.charAt(end - 1))) {
    end -= 1;
  }
  return raw.slice(0, end);
};

export const parseAddress = (raw: string): Address | undefined => {
  if (
    raw.length > LONGEST_ADDRESS ||
    !/^https?:/iu.test(raw) ||
    !URL.canParse(raw)
  ) {
    return;
  }
  const url = new URL(raw);
  return {
    host: url.host.replace(/^www\./u, "").replace(/\.(?=:|$)/u, ""),
    path: url.pathname.replace(/\/$/u, ""),
    rest: `${url.search}${url.hash}`,
    user: `${url.username}${url.password}`,
  };
};

/** A text lists no more addresses than this that anybody goes on with. */
const MOST_ADDRESSES = 5000;

/** Every address written in a text, each also as it reads up to a sign that may only close it. */
export const addressesIn = (text: string, base?: string): Address[] => {
  if (!text.includes(".") && !text.includes("/")) {
    return [];
  }
  const plain = text.replaceAll("&amp;", "&");
  const written = [
    ...[...plain.matchAll(IN_TEXT)].map(([found]) => found),
    ...[...plain.matchAll(BARE)].map(([found]) => `https://${found}`),
    ...(base === undefined ? [] : linksOf(plain, base)),
  ];
  return written.slice(0, MOST_ADDRESSES).flatMap((found) => {
    if (found.length > LONGEST_ADDRESS) {
      return [];
    }
    const whole = trimmed(found);
    const short = trimmed(whole.split(MAY_END, 1)[0] ?? "");
    return [...new Set([whole, short])].flatMap((each) => {
      const address = parseAddress(each);
      return address === undefined ? [] : [address];
    });
  });
};

/** A page's own links that leave the site out, as its Markdown or HTML writes them. */
const RELATIVE = /(?:\]\(|(?:href|src)=["'])(?<to>\/[^\s"'<>)]*)/giu;
const linksOf = (text: string, base: string) =>
  [...text.matchAll(RELATIVE)].flatMap(({ groups }) => {
    const to = groups?.to ?? "";
    return to.length <= LONGEST_ADDRESS && URL.canParse(to, base)
      ? [new URL(to, base).href]
      : [];
  });

const ESCAPES = /(?:%[0-9a-f]{2})+/giu;
/** Percent-encoding hides text and makes it longer: undone, more than once, piece by piece. */
export const decoded = (text: string) => {
  let now = text;
  for (let round = 0; round < 4; round += 1) {
    const next = now.replaceAll(ESCAPES, (escapes) => {
      try {
        return decodeURIComponent(escapes);
      } catch {
        // Bytes that are no text together may still hold plain letters one by one.
        return escapes.replaceAll(/%[2-7][0-9a-f]/giu, (one) =>
          String.fromCodePoint(Number.parseInt(one.slice(1), 16))
        );
      }
    });
    if (next === now) {
      break;
    }
    now = next;
  }
  return now;
};

/**
 * Only its letters and digits, side by side: a text cut into pieces, spelled with escapes or with
 * signs nobody sees between its letters still holds the same ones.
 */
export const lettersOf = (text: string) =>
  decoded(text)
    .normalize("NFKC")
    .toLowerCase()
    // One letter, written otherwise where a word ends: what a word is depends on what follows it.
    .replaceAll("\u03C2", "\u03C3")
    .replaceAll(/[^\p{L}\p{N}]+/gu, "");
