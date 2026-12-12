// Withings' times are unix seconds, its days local dates (YYYY-MM-DD) in a record's IANA zone.

const DAY_SECONDS = 86_400;
const DAY_MS = DAY_SECONDS * 1000;

/** Unix seconds as an ISO 8601 moment in UTC, without needless milliseconds. */
export const instantOf = (seconds: number): string =>
  new Date(seconds * 1000).toISOString().replace(".000Z", "Z");

/** An ISO 8601 moment as unix seconds. */
export const secondsOf = (instant: string): number =>
  Math.floor(Date.parse(instant) / 1000);

/** A date's midnight in UTC, as unix seconds. */
export const midnightOf = (date: string): number =>
  Date.parse(`${date}T00:00:00Z`) / 1000;

/** The UTC date of a moment given in milliseconds. */
export const dateOf = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10);

/** A date some days later (or earlier, for a negative count). */
export const addDays = (date: string, days: number): string =>
  dateOf(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS);

const ZONE = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u;
const DATE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u;

export const isDate = (value: string): boolean => DATE.test(value);

/** A record's zone as the layer's `time_zone`, when it is one the layer reads. */
export const zoneOf = (
  zone: string | null | undefined
): { readonly time_zone?: string } =>
  zone !== null && zone !== undefined && ZONE.test(zone)
    ? { time_zone: zone }
    : {};

/** The most one Sleep Get or intraday request may span. */
export const MOST_SPAN = DAY_SECONDS;

/** A span cut into pieces of at most a day each. */
export const piecesOf = (
  start: number,
  end: number
): { readonly start: number; readonly end: number }[] => {
  const pieces: { start: number; end: number }[] = [];
  for (let from = start; from < end; from += MOST_SPAN) {
    pieces.push({ end: Math.min(end, from + MOST_SPAN), start: from });
  }
  return pieces;
};
