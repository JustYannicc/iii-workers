// How large an answer may get. A document, a presentation or a search can hold far more than whoever
// called takes: some drop an answer past 100 KB whole, others one past 128 KB. So a function that can be
// read on ends its part before that, whatever a setting allows, measured as it travels: bytes of JSON.

/** The most of one answer, with room for what stands around it on its way. */
export const MOST_BYTES = 80_000;

/** What a part of an answer takes, written as JSON. */
export const bytesOf = (json: string): number =>
  Buffer.byteLength(json, "utf-8");

/**
 * How much of the start of `text` fits: at most `most` code units that take at most `bytes` in an answer,
 * and never half of a character that takes two units.
 */
export const fitting = (text: string, most: number, bytes: number): number => {
  let end = Math.max(0, Math.min(text.length, most));
  let size = bytesOf(JSON.stringify(text.slice(0, end)));
  while (end > 0 && size > bytes) {
    // Its characters take one to six bytes: the share that fits, and a little less each time.
    end = Math.min(end - 1, Math.floor((end * bytes) / size));
    size = bytesOf(JSON.stringify(text.slice(0, end)));
  }
  return end > 0 &&
    end < text.length &&
    (text.codePointAt(end - 1) ?? 0) > 0xff_ff
    ? end - 1
    : end;
};
