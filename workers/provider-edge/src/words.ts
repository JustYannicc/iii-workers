// Edge's word boundaries laid onto the words of the input text: the text split on whitespace,
// one timing per word, same count, in order. Edge reports the words it spoke, mostly as written
// ("It's", "$3.50", "U.S.A."), and none for a word it does not speak ("—"); the two are matched
// by their letters and digits, in order, so a boundary lands on the word whose letters it holds.

export interface WordTiming {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

export interface TimedText {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Letters and digits, lowercased and without accents: what both sides are matched on. */
const key = (text: string) =>
  text
    .normalize("NFKD")
    .replaceAll(/[^\p{L}\p{N}]/gu, "")
    .toLowerCase();

/** How far ahead of the last match a boundary's letters may be found. */
const LOOKAHEAD = 200;

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

export const alignWords = (
  input: string,
  boundaries: readonly TimedText[]
): WordTiming[] => {
  const words = input.split(/\s+/u).filter((word) => word !== "");
  // Every word's letters in one string, and which word each letter belongs to.
  let letters = "";
  const owner: number[] = [];
  for (const [index, word] of words.entries()) {
    const own = key(word);
    letters += own;
    // One entry per UTF-16 unit, which is what indexOf counts in.
    const from = owner.length;
    owner.length += own.length;
    owner.fill(index, from);
  }
  const starts = Array.from<number | undefined>({ length: words.length });
  const ends = Array.from<number | undefined>({ length: words.length });
  let cursor = 0;
  for (const boundary of boundaries) {
    const wanted = key(boundary.text);
    if (wanted === "") {
      continue;
    }
    // Only a window ahead of the last match is searched, so a long text stays linear.
    const window = letters.slice(cursor, cursor + LOOKAHEAD + wanted.length);
    const offset = window.indexOf(wanted);
    if (offset === -1) {
      continue;
    }
    const found = cursor + offset;
    for (let at = found; at < found + wanted.length; at += 1) {
      const word = owner[at] ?? 0;
      starts[word] = Math.min(starts[word] ?? boundary.start, boundary.start);
      ends[word] = Math.max(ends[word] ?? boundary.end, boundary.end);
    }
    cursor = found + wanted.length;
  }
  // A word Edge gave no time sits where it falls: from the end of the word before it to the start
  // of the next timed word, so the times never go backwards.
  // The next timed start after each word, from the end backwards, so the fill is linear.
  const nextStart = Array.from<number | undefined>({ length: words.length });
  for (let index = words.length - 2; index >= 0; index -= 1) {
    nextStart[index] = starts[index + 1] ?? nextStart[index + 1];
  }
  const timings: WordTiming[] = [];
  let previousEnd = 0;
  for (const [index, word] of words.entries()) {
    const start = starts[index];
    const end = ends[index];
    if (start !== undefined && end !== undefined) {
      const from = Math.max(start, previousEnd);
      timings.push({
        end: round(Math.max(end, from)),
        start: round(from),
        text: word,
      });
      previousEnd = Math.max(end, from);
      continue;
    }
    const to = Math.max(nextStart[index] ?? previousEnd, previousEnd);
    timings.push({ end: round(to), start: round(previousEnd), text: word });
    previousEnd = to;
  }
  return timings;
};
