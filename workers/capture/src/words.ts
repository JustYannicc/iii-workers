// When each word of a transcript is said, so a player can highlight it. The recogniser times the
// words it heard; the shown transcript may differ from them, by the dictionary or by clean-up, so
// its words take the times of the heard words they match, and share the time between matches.
import { Predicate, Schema } from "effect";

const TimedWordSchema = Schema.Struct({
  text: Schema.String,
  start: Schema.Finite,
  end: Schema.Finite,
});
export type TimedWord = typeof TimedWordSchema.Type;

/** The words kept with a transcript, as they are stored and sent. */
export const TimedWords = Schema.fromJsonString(Schema.Array(TimedWordSchema));

export const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean);

/** What Voice says about a stretch of a recording: a word from some recognisers, a sentence from others. */
interface Segment {
  readonly text: string;
  readonly start_secs?: number | null | undefined;
  readonly end_secs?: number | null | undefined;
}

/** `texts` one after the other between two times, longer words longer. */
const spread = (
  texts: readonly string[],
  start: number,
  end: number
): TimedWord[] => {
  const total = texts.reduce((sum, text) => sum + text.length, 0);
  const span = Math.max(0, end - start);
  let at = start;
  return texts.map((text) => {
    const from = at;
    at += total === 0 ? 0 : (span * text.length) / total;
    return { end: at, start: from, text };
  });
};

/** The timed words of `segments`, moved by `offset` seconds; none when any segment has no time. */
export const heardWords = (
  segments: readonly Segment[],
  offset: number
): TimedWord[] => {
  const out: TimedWord[] = [];
  for (const { end_secs: end, start_secs: start, text } of segments) {
    if (Predicate.isNullish(start) || Predicate.isNullish(end)) {
      return [];
    }
    out.push(...spread(wordsIn(text), start + offset, end + offset));
  }
  return out;
};

const fold = (word: string) =>
  word
    .normalize("NFC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .replaceAll("ß", "ss");

/** Pairs of equal words in `a` and `b`, in order: their longest common subsequence. */
const matches = (a: readonly string[], b: readonly string[]) => {
  const width = b.length + 1;
  const best = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      best[i * width + j] =
        a[i] !== "" && a[i] === b[j]
          ? (best[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(
              best[(i + 1) * width + j] ?? 0,
              best[i * width + j + 1] ?? 0
            );
    }
  }
  const pairs: { readonly a: number; readonly b: number }[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] !== "" && a[i] === b[j]) {
      pairs.push({ a: i, b: j });
      i += 1;
      j += 1;
    } else if (
      (best[(i + 1) * width + j] ?? 0) >= (best[i * width + j + 1] ?? 0)
    ) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
};

/** The words of `text`, timed by `heard`. Both cover the same stretch of at most a few minutes. */
export const timed = (
  text: string,
  heard: readonly TimedWord[]
): TimedWord[] => {
  const shown = wordsIn(text);
  const [first] = heard;
  const last = heard.at(-1);
  if (first === undefined || last === undefined) {
    return [];
  }
  const out: TimedWord[] = [];
  let from = 0;
  let clock = first.start;
  for (const pair of matches(
    shown.map(fold),
    heard.map((word) => fold(word.text))
  )) {
    const said = heard[pair.b] ?? last;
    out.push(...spread(shown.slice(from, pair.a), clock, said.start));
    const start = Math.max(clock, said.start);
    clock = Math.max(start, said.end);
    out.push({ end: clock, start, text: shown[pair.a] ?? "" });
    from = pair.a + 1;
  }
  out.push(...spread(shown.slice(from), clock, Math.max(clock, last.end)));
  return out;
};
