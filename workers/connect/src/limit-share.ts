// How much of a limit is left, and whether that is little: read by the page and by the warning, so
// the two never disagree. Imported by the page, so nothing here needs Node.
import type { LimitReading } from "./contracts.ts";

type Reading = typeof LimitReading.Type;

/** When a reading stops being true: its window renewed, or its period ended. */
export const renewsAt = (reading: Reading): number | undefined =>
  reading.resets_at ??
  reading.period_end ??
  (reading.every_seconds === undefined
    ? undefined
    : reading.observed_at + reading.every_seconds * 1000);

/** Counts of requests, which renew by themselves. Money, credits and storage are gone once used. */
const RENEWING: ReadonlySet<Reading["unit"]> = new Set([
  "points",
  "requests",
  "units",
]);

/** A count of requests whose renewal the service does not say: most often one of a minute. */
export const isUndated = (reading: Reading): boolean =>
  renewsAt(reading) === undefined && RENEWING.has(reading.unit);

export const isOver = (reading: Reading, now: number): boolean => {
  const at = renewsAt(reading);
  return at !== undefined && at <= now;
};

/**
 * A reading as it still holds: whole until its limit renewed, then only what the limit is, where its
 * window is known, for nobody has counted since. Nothing of a balance whose period ended.
 */
export const stillTrue = (
  reading: Reading,
  now: number
): Reading | undefined => {
  if (reading.remaining === undefined || !isOver(reading, now)) {
    return reading;
  }
  const { counts, every_seconds, limit, name, observed_at, unit } = reading;
  if (every_seconds === undefined || limit === undefined) {
    return undefined;
  }
  const rest = { every_seconds, limit, name, observed_at, unit };
  return counts === undefined ? rest : { ...rest, counts };
};

const lasting = (reading: Reading) =>
  reading.every_seconds === undefined && renewsAt(reading) === undefined;

/**
 * Two readings of one limit as one, for a service that says what was used in one answer and the
 * most there can be in another. Only where neither renews, for then both still hold, and only as
 * fresh as the older of the two.
 */
export const joined = (one: Reading, other: Reading): Reading | undefined => {
  const limit = one.limit ?? other.limit;
  const used = one.used ?? other.used;
  if (
    limit === undefined ||
    used === undefined ||
    one.remaining !== undefined ||
    other.remaining !== undefined ||
    !lasting(one) ||
    !lasting(other)
  ) {
    return undefined;
  }
  return {
    ...one,
    limit,
    observed_at: Math.min(one.observed_at, other.observed_at),
    remaining: Math.max(0, limit - used),
    used,
  };
};

/** The share left, from 0 to 1; none once it renewed, or when no whole is known. */
export const shareLeft = (
  reading: Reading,
  now: number
): number | undefined => {
  const whole = reading.limit ?? reading.included;
  return reading.remaining === undefined ||
    whole === undefined ||
    whole <= 0 ||
    isOver(reading, now)
    ? undefined
    : Math.min(1, reading.remaining / whole);
};

/** Whether little enough is left to say so. A setting of 0 never does, except for nothing left. */
export const isLow = (
  reading: Reading,
  belowPercent: number,
  now: number
): boolean => {
  const share = shareLeft(reading, now);
  return share !== undefined && share * 100 <= belowPercent;
};
