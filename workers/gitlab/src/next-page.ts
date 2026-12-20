const SPACE = /[ \t]/u;
const REGISTERED_REL = /^[a-z][a-z0-9.-]*$/iu;
const TOKEN_CHAR = /[!#$%&'*+.^_`|~0-9a-z-]/iu;

/** Skip spaces from `at`. */
const pastSpaces = (text: string, at: number) => {
  let i = at;
  while (i < text.length && SPACE.test(text.charAt(i))) {
    i += 1;
  }
  return i;
};

/** A quoted parameter value from the `"` at `at`: its text and where it ends, or null when unclosed. */
const quoted = (text: string, at: number) => {
  let value = "";
  let i = at + 1;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === '"') {
      return { end: i + 1, value };
    }
    if (c === "\\") {
      i += 1;
    }
    value += text.charAt(i);
    i += 1;
  }
  return null;
};

/** A token from `at` up to a space, `;`, `,` or `=`. */
const token = (text: string, at: number) => {
  let i = at;
  while (i < text.length && TOKEN_CHAR.test(text.charAt(i))) {
    i += 1;
  }
  return { end: i, value: text.slice(at, i) };
};

/** One entry's parameters from `at`: its relation types and where the entry ends, or null. */
const parameters = (text: string, at: number) => {
  let rels: string[] | undefined;
  let i = pastSpaces(text, at);
  while (i < text.length && text.charAt(i) !== ",") {
    if (text.charAt(i) !== ";") {
      return null;
    }
    const name = token(text, pastSpaces(text, i + 1));
    if (!name.value) {
      return null;
    }
    i = pastSpaces(text, name.end);
    let value = "";
    if (text.charAt(i) === "=") {
      i = pastSpaces(text, i + 1);
      const read = text.charAt(i) === '"' ? quoted(text, i) : token(text, i);
      if (read === null || read.end === i) {
        return null;
      }
      ({ value } = read);
      i = pastSpaces(text, read.end);
    }
    // RFC 8288 section 3.3: only the first rel on a link defines its relations.
    if (name.value.toLowerCase() === "rel" && rels === undefined) {
      // A relation is a registered name or an absolute URI.
      const types = value.toLowerCase().split(SPACE).filter(Boolean);
      if (
        types.length === 0 ||
        types.some((type) => !(REGISTERED_REL.test(type) || URL.canParse(type)))
      ) {
        return null;
      }
      rels = types;
    }
  }
  return rels === undefined ? null : { end: i, rels };
};

const PAGE = /^[1-9]\d*$/u;
const INVALID_TARGET = /[\s<>"\\]|%(?![\da-f]{2})/iu;
// check-public: allow-next-line a placeholder base for relative links, never fetched
const BASE = "https://gitlab.example.com";

/** Read one target without letting an unclosed target consume the next entry's closing bracket. */
const entryAt = (text: string, at: number) => {
  if (text.charAt(at) !== "<") {
    return null;
  }
  const close = text.indexOf(">", at + 1);
  if (close === -1) {
    return null;
  }
  const target = text.slice(at + 1, close);
  if (!target || INVALID_TARGET.test(target) || !URL.canParse(target, BASE)) {
    return null;
  }
  const params = parameters(text, close + 1);
  return params && { ...params, target };
};

/**
 * Validate every nonempty entry, even after finding next. Null means no next link.
 * Undefined means the header is malformed or the next page is ambiguous.
 */
export const nextPageIn = (
  link: string | undefined,
  asked: number
): number | null | undefined => {
  if (link === undefined) {
    return null;
  }
  let next: number | null = null;
  let at = pastSpaces(link, 0);
  while (at < link.length) {
    // HTTP lists can contain empty elements, including at either end.
    if (link.charAt(at) === ",") {
      at = pastSpaces(link, at + 1);
      continue;
    }
    const entry = entryAt(link, at);
    if (entry === null) {
      return undefined;
    }
    if (entry.rels.includes("next")) {
      const pages = new URL(entry.target, BASE).searchParams.getAll("page");
      const [page] = pages;
      const number = Number(page);
      if (
        next !== null ||
        pages.length !== 1 ||
        page === undefined ||
        !PAGE.test(page) ||
        !Number.isSafeInteger(number) ||
        number <= asked
      ) {
        return undefined;
      }
      next = number;
    }
    at = entry.end;
  }
  return next;
};
