// Chats drop an answer that is too long, some from about 100 KB on, so a long list ends before that
// and its function says what it left out.

/** The most a list in an answer may take as JSON. Quotes are escaped on the way, so well below. */
const MOST_BYTES = 60_000;

/** The first items of a list: at most `most`, and no more than an answer holds. */
export const fitting = <T>(
  items: readonly T[],
  most = Number.POSITIVE_INFINITY
): T[] => {
  const kept: T[] = [];
  let bytes = 0;
  for (const item of items) {
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (kept.length >= most || bytes > MOST_BYTES) {
      break;
    }
    kept.push(item);
  }
  return kept;
};
