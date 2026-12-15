// Text as a reader takes it: escapes of every kind an answer may spell a name through decoded,
// in lower case, so a check for a name sees it however it was written. One scan per round, by
// hand, so a text of megabytes made of nothing but escapes costs a pass, not a callback each.

/** How many rounds of decoding a text gets: a name encoded through three layers is still seen. */
const MOST_ROUNDS = 3;

/** How many digits a numeric entity may run to, its leading zeros counted. */
const MOST_DIGITS = 12;

const HEX_DIGIT = /^[0-9a-f]$/iu;
const TWO_HEX = /^[0-9a-f]{2}$/iu;
const FOUR_HEX = /^[0-9a-f]{4}$/iu;
const DECIMAL_DIGIT = /^\d$/u;

// The named entities a page or an XML answer escapes quotes and markup with.
const NAMED = [
  ["amp;", "&"],
  ["apos;", "'"],
  ["colon;", ":"],
  ["equals;", "="],
  ["gt;", ">"],
  ["lt;", "<"],
  ["num;", "#"],
  ["quest;", "?"],
  ["quot;", '"'],
  ["sol;", "/"],
] as const;

/** What an escape at a place in a text stands for, and how long it is. */
interface Decoded {
  readonly text: string;
  readonly length: number;
}

const fromCode = (code: number) =>
  Number.isFinite(code) && code <= 0x10_ff_ff ? String.fromCodePoint(code) : "";

/** The run of digits from `at`, at most MOST_DIGITS of them. */
const digitsFrom = (text: string, at: number, digit: RegExp) => {
  let end = at;
  while (end - at < MOST_DIGITS && digit.test(text[end] ?? "")) {
    end += 1;
  }
  return text.slice(at, end);
};

/** %XX. */
const percentAt = (text: string, at: number): Decoded | undefined => {
  const hex = text.slice(at + 1, at + 3);
  return TWO_HEX.test(hex)
    ? { length: 3, text: fromCode(Number.parseInt(hex, 16)) }
    : undefined;
};

/** \uXXXX. */
const unicodeAt = (text: string, at: number): Decoded | undefined => {
  const hex = text.slice(at + 2, at + 6);
  return text[at + 1] === "u" && FOUR_HEX.test(hex)
    ? { length: 6, text: fromCode(Number.parseInt(hex, 16)) }
    : undefined;
};

/** &#NN, &#xHH (with or without ;, as a browser reads them), and the named entities. */
const entityAt = (text: string, at: number): Decoded | undefined => {
  if (text[at + 1] !== "#") {
    const named = NAMED.find(([name]) => text.startsWith(name, at + 1));
    return named === undefined
      ? undefined
      : { length: named[0].length + 1, text: named[1] };
  }
  const isHex = text[at + 2] === "x" || text[at + 2] === "X";
  const start = at + (isHex ? 3 : 2);
  const digits = digitsFrom(text, start, isHex ? HEX_DIGIT : DECIMAL_DIGIT);
  if (digits === "") {
    return undefined;
  }
  const end = start + digits.length;
  return {
    length: end - at + (text[end] === ";" ? 1 : 0),
    text: fromCode(Number.parseInt(digits, isHex ? 16 : 10)),
  };
};

/** The escape at a place in a text, if one starts there. */
const escapeAt = (text: string, at: number): Decoded | undefined => {
  const first = text[at];
  if (first === "%") {
    return percentAt(text, at);
  }
  if (first === "\\") {
    return unicodeAt(text, at);
  }
  return first === "&" ? entityAt(text, at) : undefined;
};

/** One round of decoding: every escape the text holds, in one scan. */
const decodedOnce = (text: string): string => {
  const parts: string[] = [];
  let from = 0;
  let at = 0;
  while (at < text.length) {
    const decoded = escapeAt(text, at);
    if (decoded === undefined) {
      at += 1;
    } else {
      parts.push(text.slice(from, at), decoded.text);
      at += decoded.length;
      from = at;
    }
  }
  parts.push(text.slice(from));
  return parts.join("");
};

/** Whether a text holds anything to decode: a percent sign, a backslash or an ampersand. */
const ENCODED = /[%&\\]/u;

/**
 * Text as a reader would take it, in lower case: percent-encoding, JSON's \u escapes and HTML's
 * entities decoded, round after round in any order they were applied in, so a name spelled
 * through them is still seen. A text with nothing to decode is not passed over. One that would
 * still decode after MOST_ROUNDS is not known: nothing, and the caller takes it as unsafe.
 */
export const plain = (text: string): string | undefined => {
  let decoded = text;
  for (let round = 0; round <= MOST_ROUNDS; round += 1) {
    if (!ENCODED.test(decoded)) {
      return decoded.toLowerCase();
    }
    const next = decodedOnce(decoded);
    if (next === decoded) {
      return decoded.toLowerCase();
    }
    if (round === MOST_ROUNDS) {
      return undefined;
    }
    decoded = next;
  }
  return undefined;
};
