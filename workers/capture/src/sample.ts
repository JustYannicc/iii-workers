export const SAMPLE_LIMIT = 8000;
export const SAMPLE_HEAD = 3999;
export const SAMPLE_TAIL = 3998;
const SAMPLE_MARKER = " … ";

export const prefix = (text: string, maximum: number): string => {
  let end = Math.min(maximum, text.length);
  if (
    end > 0 &&
    end < text.length &&
    (text.codePointAt(end - 1) ?? 0) > 0xff_ff
  ) {
    end -= 1;
  }
  return text.slice(0, end);
};

export const suffix = (text: string, maximum: number): string => {
  let start = Math.max(0, text.length - maximum);
  if (
    start > 0 &&
    start < text.length &&
    (text.codePointAt(start - 1) ?? 0) > 0xff_ff
  ) {
    start += 1;
  }
  return text.slice(start);
};

export const joinSample = (head: string, tail: string) =>
  `${head}${SAMPLE_MARKER}${tail}`;

/** Keep the original when it fits. Larger text uses a bounded, Unicode-safe sample. */
export const sampleText = (text: string): string =>
  text.length <= SAMPLE_LIMIT
    ? text
    : joinSample(prefix(text, SAMPLE_HEAD), suffix(text, SAMPLE_TAIL));
