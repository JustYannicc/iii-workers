// Whether a text, as a reader takes it (src/plain-text.ts), assigns a credential a value or
// mentions one at all. Names are matched as written in lower case after decoding; each scan
// is linear in the text's size.
import { plain } from "./plain-text.ts";

/** What a blanked value reads as. */
export const WITHHELD = "[withheld]";

/**
 * What ends a value: space, a quote, a backslash before one, or a separator or closing bracket.
 * A value of nothing must be followed by one, or by the end of the text; so must the blanked one.
 * Anything else, an opening bracket included, is more of a value.
 */
const ENDS_VALUE = /[\s"'&,;)\]}>]/u;

/** Whether the value at `at` ends there: the text's end, or a character that ends a value. */
const endsValue = (read: string, at: number) => {
  const character = read[at];
  if (character === undefined) {
    return true;
  }
  if (character === "\\") {
    const escaped = read[at + 1];
    return escaped === '"' || escaped === "'";
  }
  return ENDS_VALUE.test(character);
};

/** Characters that may stand between a name and its value: quotes, their escapes, and space. */
const isPadding = (character: string | undefined) =>
  character === '"' ||
  character === "'" ||
  character === "\\" ||
  character === " " ||
  character === "\t" ||
  character === "\r" ||
  character === "\n";

/**
 * Whether a text assigns a credential a value that is not blanked, as a URL, a form, a header or
 * a JSON string written into a string does: every credential name followed by =, => or : (quotes and
 * space aside) must be followed by nothing, or by the blanked value and then no more of a value.
 */
export const assignsCredential = (
  names: readonly string[],
  text: string
): boolean => {
  const read = plain(text);
  if (read === undefined) {
    return true;
  }
  return names.some((name) => {
    for (
      let at = read.indexOf(name);
      at !== -1;
      at = read.indexOf(name, at + name.length)
    ) {
      let next = at + name.length;
      while (isPadding(read[next])) {
        next += 1;
      }
      if (read[next] === "=" || read[next] === ":") {
        next += 1;
        // Ruby's hashes and some dumps write name => value.
        if (read[next] === ">") {
          next += 1;
        }
        while (isPadding(read[next])) {
          next += 1;
        }
        const after = read.startsWith(WITHHELD, next)
          ? next + WITHHELD.length
          : next;
        if (!endsValue(read, after)) {
          return true;
        }
      }
    }
    return false;
  });
};

/** Whether a text, decoded, mentions any of these names at all. */
export const mentionsAny = (
  names: readonly string[],
  text: string
): boolean => {
  const read = plain(text);
  return read === undefined || names.some((name) => read.includes(name));
};
