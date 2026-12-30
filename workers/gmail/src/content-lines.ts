// Whether the lines of a signature or a quoted mail stand in another text too. A mail program breaks
// lines elsewhere, writes an address without its scheme and marks a quote with > or not, and an
// answer may stand between two lines of a quote: all of that is still the same.

/** A line as it is held against others: its letters alone, without blanks, schemes and marks. */
const lineOf = (written: string) =>
  written
    .normalize("NFC")
    .replace(/^[\s>]+/u, "")
    .replaceAll(/https?:\/\/|mailto:|tel:/giu, "")
    .replaceAll(/(?<=[\p{L}\p{N}])\/(?=[\s)>\],.;]|$)/gu, "")
    .replaceAll(/[\s\p{Cf}]/gu, "");

/** Lines put together, and where each begins and ends in that. */
export interface Lines {
  readonly begins: readonly number[];
  /** The line after each end. */
  readonly nextAt: ReadonlyMap<number, number>;
  readonly text: string;
}

/** Lines to be held against others; empty ones are none. */
export const linesOf = (written: readonly string[]): Lines => {
  const begins: number[] = [];
  const nextAt = new Map<number, number>();
  const lines = written.flatMap((each) => lineOf(each) || []);
  let end = 0;
  for (const [at, line] of lines.entries()) {
    begins.push(end);
    end += line.length;
    nextAt.set(end, at + 1);
  }
  return { begins, nextAt, text: lines.join("") };
};

/** How many characters are compared before it is given up: far more than any mail needs. */
const MOST_COMPARED = 2_000_000;

/** Counts what was compared, over all that is looked for in one change. */
export interface Effort {
  compared: number;
}

/** Whether it takes too long to say more. */
export const isTooMuch = ({ compared }: Effort) => compared > MOST_COMPARED;

/**
 * The longest run of whole lines that begins with line `at` of `part` and line `from` of `whole` and
 * says the same in both, wherever each is broken: the lines after it, or null.
 */
const runFrom = (
  part: Lines,
  whole: Lines,
  [at, from]: readonly [number, number],
  effort: Effort
): readonly [number, number] | null => {
  const inPart = part.begins[at] ?? part.text.length;
  const inWhole = whole.begins[from] ?? whole.text.length;
  let found: readonly [number, number] | null = null;
  for (
    let length = 0;
    inPart + length < part.text.length &&
    part.text[inPart + length] === whole.text[inWhole + length];
    length += 1
  ) {
    effort.compared += 1;
    const next = part.nextAt.get(inPart + length + 1);
    const nextInWhole = whole.nextAt.get(inWhole + length + 1);
    if (next !== undefined && nextInWhole !== undefined) {
      found = [next, nextInWhole];
    }
  }
  return found;
};

/**
 * The line of `whole` after all lines of `part`, found in their order from line `start` on; null when
 * one is missing, or when it takes too long to say.
 */
const endOf = (part: Lines, whole: Lines, start: number, effort: Effort) => {
  let at = 0;
  let from = start;
  while (at < part.begins.length) {
    effort.compared += 1;
    if (from >= whole.begins.length || isTooMuch(effort)) {
      return null;
    }
    const run = runFrom(part, whole, [at, from], effort);
    [at, from] = run ?? [at, from + 1];
  }
  return from;
};

/** How many times all of `part` stands in `whole`, one after the other. */
export const timesIn = (part: Lines, whole: Lines, effort: Effort) => {
  let times = 0;
  for (
    let end = endOf(part, whole, 0, effort);
    end !== null && part.begins.length > 0;
    end = endOf(part, whole, end, effort)
  ) {
    times += 1;
  }
  return times;
};
