// How old a group's readings are. An account that is cooling down takes no requests, so its last
// reading only gets older: it is named on its own and never speaks for the others.
import { READING_OLD_MS, sinceText } from "./limits.ts";
import type { Reading } from "./limits.ts";

const spanOf = (
  readings: readonly Reading[],
  cooling: boolean,
  now: number
) => {
  const times = readings.flatMap((each) =>
    each.cooling === cooling ? [each.at] : []
  );
  if (times.length === 0) {
    return null;
  }
  const oldest = Math.min(...times);
  const since = sinceText(oldest, now);
  return {
    count: times.length,
    mixed: since !== sinceText(Math.max(...times), now),
    old: now - oldest >= READING_OLD_MS,
    since,
  };
};

/** "just now", or "oldest 3h ago" when the ages differ; null when every account is cooling down. */
export const exactAgeText = (readings: readonly Reading[], now: number) => {
  const span = spanOf(readings, false, now);
  return span && (span.mixed ? `oldest ${span.since}` : span.since);
};

/** "read 3h ago" or "oldest read 3h ago" once a reading is an hour old; nothing while all are fresh. */
export const ageText = (readings: readonly Reading[], now: number) => {
  const span = spanOf(readings, false, now);
  return span?.old === true
    ? `${span.mixed ? "oldest read" : "read"} ${span.since}`
    : null;
};

/** "1 of 9 cooling down, last read 4d 23h ago", once such a reading is an hour old. */
export const coolingText = (
  readings: readonly Reading[],
  accounts: number,
  now: number
) => {
  const span = spanOf(readings, true, now);
  return span?.old === true
    ? `${span.count} of ${accounts} cooling down, ${span.mixed ? "oldest" : "last"} read ${span.since}`
    : null;
};
