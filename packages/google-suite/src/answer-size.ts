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
 * and never half of a character that takes two units. Nothing where there is no room at all.
 */
export const fitting = (text: string, most: number, bytes: number): number => {
  const fits = (length: number) =>
    bytesOf(JSON.stringify(text.slice(0, length))) <= bytes;
  let end = Math.max(0, Math.min(text.length, most));
  if (!fits(end)) {
    // The longest start that does, found by halves: `end` fits, or is nothing, and `over` does not.
    let over = end;
    end = 0;
    while (over - end > 1) {
      const middle = Math.floor((end + over) / 2);
      if (fits(middle)) {
        end = middle;
      } else {
        over = middle;
      }
    }
  }
  return end > 0 &&
    end < text.length &&
    (text.codePointAt(end - 1) ?? 0) > 0xff_ff
    ? end - 1
    : end;
};
