// The words of a clip, as Video lines them up with the script: the input text split on
// whitespace, audio tags (`[monotone]`, `[laughs softly]`) left out. A provider's word times are
// kept only when they are exactly those words, one for one; otherwise the clip has none, and
// the answer says why. Pure.

/** How far past the audio's measured end a word may end: an MP3's trimmed delay and padding, and rounding. */
const PAST_END = 0.1;

/** An audio tag: anything in square brackets, which a voice acts on and does not say. */
// As the router reads one: from the last `[` before a `]`, on one line.
const TAG = /\[[^\][\n\r]*\]/gu;

/** A word as the provider's and the text's are compared: NFKC, lowercase, letters and digits only. */
const comparable = (word: string) =>
  word
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "");

/**
 * The words a clip's text says, in order: split on whitespace, audio tags left out, and only
 * tokens with a letter or a digit, so a spaced dash or a lone "..." is no word to time.
 */
export const wordsOf = (text: string): readonly string[] =>
  text
    // A tag goes without a trace, as the router drops it: `Really?[laughs]Yes` is one word.
    .replaceAll(TAG, "")
    .split(/\s+/u)
    .filter((word) => comparable(word) !== "");

export interface Timed {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export type Checked =
  | { readonly ok: true; readonly words: readonly Timed[] }
  | { readonly ok: false; readonly why: string };

/**
 * The provider's word times when they are the clip's words: same count, each in order and
 * not running backwards. The words keep the input's own spelling, so a provider that changed
 * punctuation or case does not change the script.
 */
export const checkWords = (
  text: string,
  given: readonly Timed[] | undefined,
  seconds: number
): Checked => {
  if (given === undefined) {
    return { ok: false, why: "the provider gave no word times" };
  }
  const expected = wordsOf(text);
  const spoken = given.filter((word) => wordsOf(word.text).length > 0);
  if (spoken.length !== expected.length) {
    return {
      ok: false,
      why: `the provider gave ${spoken.length} word times for ${expected.length} words`,
    };
  }
  let last = 0;
  const words: Timed[] = [];
  for (const [index, word] of spoken.entries()) {
    if (word.start < 0) {
      return {
        ok: false,
        why: "the provider's word times start before the audio",
      };
    }
    if (!(word.start >= last - 1e-6 && word.end >= word.start)) {
      return { ok: false, why: "the provider's word times run backwards" };
    }
    // Times past the audio's end are the provider's misalignment: said, never trimmed to fit.
    if (word.end > seconds + PAST_END) {
      return {
        ok: false,
        why: "the provider's word times run past the end of the audio",
      };
    }
    // Each time must be the word it is given to: the same letters and digits, in any case.
    if (comparable(word.text) !== comparable(expected[index] ?? "")) {
      return {
        ok: false,
        why: `the provider's word ${index + 1} is not the text's word ${index + 1}`,
      };
    }
    last = word.start;
    words.push({
      end: word.end,
      start: word.start,
      text: expected[index] ?? word.text,
    });
  }
  return { ok: true, words };
};

/** Where a preset puts its tag: before each clause, or before each sentence. */
export type Placement = "sentence" | "clause";

/** Unicode White_Space, as Rust's `char::is_whitespace`, which the voice worker splits on. */
const WHITE =
  /[\t\n\v\f\r \u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;
const SENTENCE_END = new Set([".", "!", "?", "…", "。", "！", "？"]);
const CLAUSE_END = new Set([...SENTENCE_END, ",", ";", ":", "—", "、", "，"]);
const CLOSING = new Set(['"', "'", "”", "’", ")", "]", "»", "」"]);

/**
 * The text sent to the voice, with the preset's tag before every clause or sentence, exactly as
 * the voice worker's `apply_tags` puts it: a boundary is end punctuation (for clauses also `,`
 * `;` `:` `—` `、` `，`), with any closing quote or bracket after it, followed by white space, or
 * a line break. A segment that already starts with the tag keeps one copy.
 */
export const withTag = (
  text: string,
  tag: { readonly tag: string; readonly placement: Placement } | undefined
): string => {
  const mark = tag?.tag.trim() ?? "";
  if (tag === undefined || mark === "") {
    return text;
  }
  const ends = tag.placement === "sentence" ? SENTENCE_END : CLAUSE_END;
  let out = "";
  let atStart = true;
  let afterBoundary = false;
  let at = 0;
  for (const char of text) {
    if (WHITE.test(char)) {
      if (afterBoundary || char === "\n") {
        atStart = true;
        afterBoundary = false;
      }
    } else {
      if (atStart) {
        if (!text.startsWith(mark, at)) {
          out += `${mark} `;
        }
        atStart = false;
      }
      afterBoundary = ends.has(char) || (afterBoundary && CLOSING.has(char));
    }
    out += char;
    at += char.length;
  }
  return out;
};
