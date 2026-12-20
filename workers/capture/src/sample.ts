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

export interface SampleResult {
  readonly text: string;
  readonly truncated: boolean;
}

/** Build the same bounded sample from either one string or streamed text chunks. */
export const sampleAccumulator = () => {
  let full = "";
  let head = "";
  let tail = "";
  let truncated = false;

  return {
    add(text: string) {
      if (text.length === 0) {
        return;
      }
      if (truncated) {
        tail = suffix(tail + text, SAMPLE_TAIL);
        return;
      }
      const complete = full + text;
      if (complete.length <= SAMPLE_LIMIT) {
        full = complete;
        return;
      }
      truncated = true;
      head = prefix(complete, SAMPLE_HEAD);
      tail = suffix(complete, SAMPLE_TAIL);
      full = "";
    },
    finish(): SampleResult {
      return {
        text: truncated ? joinSample(head, tail) : full,
        truncated,
      };
    },
  };
};

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Return a prefix within a UTF-16-unit budget without splitting a grapheme. */
export const graphemePrefix = (text: string, maximum: number): string => {
  let end = 0;
  for (const { segment } of segmenter.segment(text)) {
    if (end + segment.length > maximum) {
      break;
    }
    end += segment.length;
  }
  return text.slice(0, end);
};

/** Keep the original when it fits. Larger text uses a bounded, Unicode-safe sample. */
export const sampleText = (text: string): string => {
  const sample = sampleAccumulator();
  sample.add(text);
  return sample.finish().text;
};
