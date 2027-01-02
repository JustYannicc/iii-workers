// When a query runs from and to. Grafana reads a time it does not know as 1970 and runs the query
// all the same, so only what its own library is known to read is a time here, and the person reads
// what Grafana makes of it:
// https://github.com/grafana/grafana-plugin-sdk-go/blob/v0.275.0/backend/gtime/time_range.go
// on https://github.com/jszwedko/go-datemath, as Grafana 12 pins them. Pure.

/**
 * A day, or a moment on one: at most three decimals, an offset only with its colon, no hour that a
 * clock lacks. Years far off overflow on their way to a data source.
 */
const MOMENT =
  /^(?<day>(?:19|2[01])\d{2}-\d{2}-\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d))?$/u;
/** In milliseconds, 13 digits since 2001: fewer are seconds, a year or `20261224`. */
const EPOCH = /^[1-9]\d{12}$/u;
/** The first moment of 2200, in them: a day may not be after it either. */
const LAST = 7_258_118_400_000;
const RELATIVE =
  /^now(?<steps>(?:[+-]\d{1,9}[smhdwMQy]){0,3})(?:\/(?:[smhdwM]|f?[Qy]))?$/u;
const STEP = /(?<amount>\d+)(?<unit>[a-zA-Z])/gu;

/** How many days each unit lasts. */
const DAYS = new Map([
  ["M", 30.4375],
  ["Q", 91.3125],
  ["d", 1],
  ["h", 1 / 24],
  ["m", 1 / 1440],
  ["s", 1 / 86_400],
  ["w", 7],
  ["y", 365.25],
]);
/** A hundred years: further off, a time overflows on its way to a data source. */
const FURTHEST = 36_525;

const daysIn = (steps: string) =>
  [...steps.matchAll(STEP)].reduce(
    (sum, { groups }) =>
      sum + Number(groups?.amount) * (DAYS.get(groups?.unit ?? "") ?? Infinity),
    0
  );

/** Whether the calendar has a day: Grafana reads `2026-01-00` as the last of December. */
const isDay = (day: string) => {
  const midnight = new Date(`${day}T00:00:00.000Z`);
  return (
    !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(day)
  );
};

/** Without the seconds and milliseconds that are none. */
const short = (moment: string) =>
  moment.replace(
    /(?<=T\d{2}:\d{2})(?::00)?(?:\.0+)?(?=Z|[+-]\d{2}:\d{2}$)/u,
    ""
  );

/** A time as Grafana takes it, for the person to read; undefined for one it does not read. */
export const timeRead = (given: string): string | undefined => {
  if (EPOCH.test(given)) {
    return Number(given) < LAST
      ? short(new Date(Number(given)).toISOString())
      : undefined;
  }
  const day = MOMENT.exec(given)?.groups?.day;
  if (day !== undefined) {
    if (!isDay(day)) {
      return undefined;
    }
    // A day alone is its first moment, at the end of a range too.
    return given === day ? `${day}T00:00Z` : short(given);
  }
  const steps = RELATIVE.exec(given)?.groups?.steps;
  if (steps === undefined || daysIn(steps) > FURTHEST) {
    return undefined;
  }
  // Grafana's server knows no other fiscal year than the calendar's.
  return given.replace("/f", "/");
};

const DAY = /^\d{4}-\d{2}-\d{2}T/u;
/** From when to when, a day they share once; undefined when either is no time. */
const rangeRead = (from: string, to: string) => {
  const start = timeRead(from);
  const end = timeRead(to);
  if (start === undefined || end === undefined) {
    return;
  }
  const [day] = DAY.exec(start) ?? [];
  return `${start} to ${day !== undefined && end.startsWith(day) ? end.slice(day.length) : end}`;
};

/** The range of a query: the last hour where the call says nothing else. */
interface Range {
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}
/** A query's range as the person reads it; undefined when Grafana would not read one of its ends. */
export const rangeOf = ({ from = "now-1h", to = "now" }: Range) =>
  rangeRead(from, to);
// An incomplete date or time in the call can also be a part of this fixed example.
const DAY_EXAMPLE = "2026-12-24";
const TIME_EXAMPLE = "08:00";
const MINUTE_EXAMPLE = `${DAY_EXAMPLE}T${TIME_EXAMPLE}`;
export const rangeExamples = () => [
  DAY_EXAMPLE.slice(0, 4),
  DAY_EXAMPLE.slice(0, 7),
  DAY_EXAMPLE,
  TIME_EXAMPLE,
  MINUTE_EXAMPLE,
];

/** What is wrong with a query's range: which forms to send. */
export const wrongRange = (range: Range) =>
  rangeOf(range) === undefined
    ? `from and to are times as Grafana reads them: ${MINUTE_EXAMPLE}:00Z (Z or +01:00, at most three decimals), ${DAY_EXAMPLE}, epoch milliseconds in 13 digits, or now-1h, now/d`
    : undefined;
