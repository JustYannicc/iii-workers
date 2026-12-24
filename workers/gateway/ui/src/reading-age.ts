// How old a group's readings are. An account that takes no requests (cooling down, used up,
// refused) is not read again until it does, so its last reading only gets older: it is named on
// its own and never speaks for the others.
import { READING_OLD_MS, restWords, sinceText } from "./limits.ts";
import type { Reading } from "./limits.ts";

const spanOf = (readings: readonly Reading[], now: number) => {
  const times = readings.flatMap(({ at }) => (at === null ? [] : [at]));
  if (times.length === 0) {
    return null;
  }
  const oldest = Math.min(...times);
  const since = sinceText(oldest, now);
  return {
    mixed: since !== sinceText(Math.max(...times), now),
    old: now - oldest >= READING_OLD_MS,
    since,
  };
};

const activeSpan = (readings: readonly Reading[], now: number) =>
  spanOf(
    readings.filter(({ rest }) => rest === null),
    now
  );

/** "read 3h ago" or "oldest read 3h ago" once a reading is an hour old; nothing while all are fresh. */
export const ageText = (readings: readonly Reading[], now: number) => {
  const span = activeSpan(readings, now);
  return span?.old === true
    ? `${span.mixed ? "oldest read" : "read"} ${span.since}`
    : null;
};

const restingSpan = (readings: readonly Reading[], now: number) => {
  const rests = readings.flatMap(({ rest }) => (rest === null ? [] : [rest]));
  const span = spanOf(
    readings.filter(({ rest }) => rest !== null),
    now
  );
  return (
    span && {
      old: span.old,
      since: span.since,
      text: `${rests.length} of ${readings.length} ${restWords(rests)}, ${span.mixed ? "oldest" : "last"} read ${span.since}`,
    }
  );
};

/** "1 of 9 cooling down, last read 4d 23h ago", once such a reading is an hour old. */
export const restingText = (readings: readonly Reading[], now: number) => {
  const span = restingSpan(readings, now);
  return span?.old === true ? span.text : null;
};

/** What a model's row adds to its lab's lines: its own old ages, unless those lines give the same. */
export const modelAgeText = (
  readings: readonly Reading[],
  lab: readonly Reading[],
  now: number
) => {
  const parts = [
    activeSpan(readings, now)?.since === activeSpan(lab, now)?.since
      ? null
      : ageText(readings, now),
    restingSpan(readings, now)?.since === restingSpan(lab, now)?.since
      ? null
      : restingText(readings, now),
  ].filter((part) => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
};

/** Both ages however fresh: "1m ago · 1 of 9 cooling down, last read 4d 23h ago". */
export const detailAgeText = (readings: readonly Reading[], now: number) => {
  const span = activeSpan(readings, now);
  const active = span && (span.mixed ? `oldest ${span.since}` : span.since);
  const resting = restingSpan(readings, now)?.text ?? null;
  return active !== null && resting !== null
    ? `${active} · ${resting}`
    : (active ?? resting);
};
