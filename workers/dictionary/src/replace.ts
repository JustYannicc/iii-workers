// The replacement rule: one function, used by dictionary::lookup and copied exactly by every
// device that applies the dictionary itself. It runs after the recogniser and before clean-up.
// The README states it as the contract; every term below is defined there the same way.
//
// - A rule says: the phrase `from` becomes `to` (an entry's word, its own spelling).
// - Text is read code point by code point. Each code point is folded on its own: lowercased by
//   the full Unicode mapping of that one code point (no context, no locale), and final sigma ς
//   becomes σ. Two pieces of text match when their folded code points are the same. Nothing is
//   normalised (NFC and NFD spellings differ).
// - A word character is a code point of general category L, M or N, or `_`, `'`, `’`. A match
//   starts and ends at a code point boundary where the code point outside it is not a word
//   character (or at the start or end). So `don't` holds no `don`.
// - A phrase's words are separated by one or more whitespace code points: those of WHITESPACE.
// - Scanning goes left to right. At each place, of the rules that match there, the one that wins
//   is the longest (by UTF-16 length of the phrase with one space between words), then the first
//   by folded phrase, then by `to`, in code-unit order. It takes its span, which is not looked at
//   again, even when its text is already exactly `to` (then it is left alone and not reported).
// - A phrase with a lone surrogate, or none, is no rule. The same folded phrase on two rules: the
//   one first in that order wins.
// - Spans are [start, end) in UTF-16 code units of the input.
//
// Pure: text and rules in, text and corrections out. A phonetic matcher would be a second rule
// kind beside this one, with the same output; nothing here assumes it is the only one.

export interface Rule {
  readonly from: string;
  readonly to: string;
}

export interface Correction {
  readonly from: string;
  readonly to: string;
  readonly span: readonly [number, number];
}

export interface Replaced {
  readonly text: string;
  readonly corrections: readonly Correction[];
}

/** The whitespace code points between a phrase's words (those of JavaScript's `\s`). */
export const WHITESPACE: ReadonlySet<number> = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x16_80, 0x20_00, 0x20_01, 0x20_02,
  0x20_03, 0x20_04, 0x20_05, 0x20_06, 0x20_07, 0x20_08, 0x20_09, 0x20_0a,
  0x20_28, 0x20_29, 0x20_2f, 0x20_5f, 0x30_00, 0xfe_ff,
]);

const LETTER_MARK_NUMBER = /^[\p{L}\p{M}\p{N}]$/u;
const EXTRA_WORD = new Set(["_", "'", "’"]);
const FINAL_SIGMA = 0x3_c2;

const isWord = (codePoint: number | null | undefined) => {
  if (codePoint === null || codePoint === undefined) {
    return false;
  }
  const char = String.fromCodePoint(codePoint);
  return EXTRA_WORD.has(char) || LETTER_MARK_NUMBER.test(char);
};

/** A high surrogate with no low one after it, or a low one with no high one before it. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

const isLowSurrogate = (unit: number) => unit >= 0xdc_00 && unit <= 0xdf_ff;

/** The code point that ends just before `at`, a surrogate pair read whole; null at the start. */
const codePointBefore = (text: string, at: number) => {
  if (at <= 0) {
    return null;
  }
  // A low surrogate on its own reads as itself; with its high surrogate before it, as the pair.
  const unit = text.codePointAt(at - 1) ?? null;
  const pair = at >= 2 ? (text.codePointAt(at - 2) ?? 0) : 0;
  return unit !== null && isLowSurrogate(unit) && pair > 0xff_ff ? pair : unit;
};

const isSpace = (text: string, at: number) =>
  at < text.length && WHITESPACE.has(text.codePointAt(at) ?? 0);

/** One code point folded: lowercased on its own, final sigma as σ. */
const foldCodePoint = (codePoint: number) =>
  codePoint === FINAL_SIGMA
    ? "σ"
    : String.fromCodePoint(codePoint).toLowerCase();

/** A string folded code point by code point. */
export const fold = (text: string) => {
  let out = "";
  for (const char of text) {
    out += foldCodePoint(char.codePointAt(0) ?? 0);
  }
  return out;
};

/** A phrase's words, split on the whitespace above. */
const wordsOfPhrase = (phrase: string): readonly string[] => {
  const words: string[] = [];
  let current = "";
  for (const char of phrase) {
    if (WHITESPACE.has(char.codePointAt(0) ?? 0)) {
      if (current !== "") {
        words.push(current);
      }
      current = "";
    } else {
      current += char;
    }
  }
  if (current !== "") {
    words.push(current);
  }
  return words;
};

/** A phrase as one space between words, the form rules are compared in. */
export const normalized = (phrase: string) => wordsOfPhrase(phrase).join(" ");

interface Prepared {
  readonly rule: Rule;
  /** Its place in the order rules win in: lower wins. */
  readonly rank: number;
}

const codeUnitOrder = (a: string, b: string) => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/** A node of the rules' word tree: the rule whose phrase ends here, and the words that go on. */
interface Node {
  rule: Prepared | undefined;
  readonly next: Map<string, Node>;
  /** The UTF-16 lengths of the folded words in `next`. */
  readonly lengths: Set<number>;
}

const node = (): Node => ({
  lengths: new Set(),
  next: new Map(),
  rule: undefined,
});

/** The rules as a tree of folded words, each phrase ending at a node that names its winning rule. */
const treeOf = (rules: readonly Rule[]) => {
  const prepared = rules.flatMap((rule) => {
    const from = normalized(rule.from);
    if (from === "" || LONE_SURROGATE.test(from)) {
      return [];
    }
    return [{ folded: fold(from), from, to: rule.to }];
  });
  const sorted = prepared.toSorted(
    (a, b) =>
      b.from.length - a.from.length ||
      codeUnitOrder(a.folded, b.folded) ||
      codeUnitOrder(a.to, b.to)
  );
  const root = node();
  for (const [rank, rule] of sorted.entries()) {
    let at = root;
    for (const word of rule.folded.split(" ")) {
      let next = at.next.get(word);
      if (next === undefined) {
        next = node();
        at.next.set(word, next);
        at.lengths.add(word.length);
      }
      at = next;
    }
    // The first in the order keeps the phrase.
    at.rule ??= { rank, rule: { from: rule.from, to: rule.to } };
  }
  return root;
};

/**
 * Every rule whose phrase matches at `at`, as [rule, end]: each word matched by the folded code
 * points of the text, whitespace between words, and no word character after the last.
 */
const matchesAt = (text: string, at: number, root: Node) => {
  const found: (readonly [Prepared, number])[] = [];
  const walk = (from: Node, start: number) => {
    const longest = Math.max(0, ...from.lengths);
    let folded = "";
    let position = start;
    while (position < text.length && folded.length < longest) {
      const codePoint = text.codePointAt(position) ?? 0;
      if (WHITESPACE.has(codePoint)) {
        return;
      }
      folded += foldCodePoint(codePoint);
      position += codePoint > 0xff_ff ? 2 : 1;
      const next = from.lengths.has(folded.length)
        ? from.next.get(folded)
        : undefined;
      if (next !== undefined) {
        if (next.rule !== undefined && !isWord(text.codePointAt(position))) {
          found.push([next.rule, position]);
        }
        if (next.next.size > 0 && isSpace(text, position)) {
          let after = position;
          while (isSpace(text, after)) {
            after += 1;
          }
          walk(next, after);
        }
      }
    }
  };
  walk(root, at);
  return found;
};

interface Match {
  readonly rule: Rule;
  readonly found: string;
  readonly at: number;
}

/** Rules made ready to apply, so many texts can be checked against one list without rebuilding it. */
export interface Compiled {
  readonly root: Node;
}

/** Makes rules ready to apply. */
export const compile = (rules: readonly Rule[]): Compiled => ({
  root: treeOf(rules),
});

/** Every place a rule wins, left to right, as the rule says. */
const scan = (text: string, compiled: Compiled): readonly Match[] => {
  const { root } = compiled;
  const matches: Match[] = [];
  let at = 0;
  while (at < text.length) {
    // After no word character. A well-formed phrase cannot match from inside a surrogate pair.
    let best: readonly [Prepared, number] | undefined;
    if (!isWord(codePointBefore(text, at))) {
      for (const candidate of matchesAt(text, at, root)) {
        if (best === undefined || candidate[0].rank < best[0].rank) {
          best = candidate;
        }
      }
    }
    if (best === undefined) {
      at += 1;
    } else {
      const [won, end] = best;
      matches.push({ at, found: text.slice(at, end), rule: won.rule });
      at = end;
    }
  }
  return matches;
};

/** Applies the rules to the text, as the rule above says. */
export const applyReplacements = (
  text: string,
  rules: readonly Rule[] | Compiled
): Replaced => {
  const corrections: Correction[] = [];
  let out = "";
  let last = 0;
  for (const { at, found, rule } of scan(
    text,
    "root" in rules ? rules : compile(rules)
  )) {
    if (found !== rule.to) {
      corrections.push({
        from: found,
        span: [at, at + found.length],
        to: rule.to,
      });
      out += text.slice(last, at) + rule.to;
      last = at + found.length;
    }
  }
  return { corrections, text: out + text.slice(last) };
};

/** Words to find, made ready: each a rule from the word to itself. */
export const compileWords = (words: readonly string[]): Compiled =>
  compile(words.map((word) => ({ from: word, to: word })));

/** The distinct words of `words` the text holds as whole words, in the order they first appear. */
export const wordsFound = (
  text: string,
  words: readonly string[] | Compiled
): readonly string[] => {
  const seen: string[] = [];
  for (const { rule } of scan(
    text,
    "root" in words ? words : compileWords(words)
  )) {
    if (!seen.includes(rule.to)) {
      seen.push(rule.to);
    }
  }
  return seen;
};
