// Time arithmetic the functions share: wall clocks in a zone, where an event starts as a moment,
// ranges from a caller's from, to and days, and busy intervals merged.
import type { When } from "./shapes.ts";

/** The wall clock in `zone` at moment `at`, as if it were UTC: Intl names no offset directly. */
export const zoneParts = (zone: string, at: number) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    month: "numeric",
    second: "numeric",
    timeZone: zone,
    year: "numeric",
  }).formatToParts(new Date(at));
  const part = (type: string) =>
    Number(parts.find((each) => each.type === type)?.value ?? 0);
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour"),
    part("minute"),
    part("second")
  );
};

/** Midnight at the start of `date` in `zone`, as a moment; UTC's when the zone is unknown. */
export const midnight = (date: string, zone: string | undefined) => {
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (zone === undefined) {
    return utc;
  }
  try {
    // The zone's offset near that midnight, then once more at the guess, for a day that changes it.
    const guess = utc - (zoneParts(zone, utc) - utc);
    return utc - (zoneParts(zone, guess) - guess);
  } catch {
    // A zone Intl does not know.
    return utc;
  }
};

/** When an event starts, as a moment: all-day ones at midnight in `zone`, deleted ones last. */
export const startsAt = (when: When | null, zone: string | undefined) => {
  if (when === null) {
    return Number.POSITIVE_INFINITY;
  }
  return when.all_day
    ? midnight(when.start_date, zone)
    : Date.parse(when.start);
};

const DAY = 86_400_000;

/** A time as Google wants it: seconds written out. */
export const withSeconds = (time: string) =>
  /T\d{2}:\d{2}(?:Z|[+-]|$)/u.test(time)
    ? time.replace(/(?<minutes>T\d{2}:\d{2})/u, "$<minutes>:00")
    : time;

/** `from` and `to` from the caller's range, now and the default days filling the gaps. */
export const rangeOf = (
  input: { from?: string; to?: string; days?: number },
  now: number,
  defaultDays: number
): { from: string; to: string } | string => {
  const from =
    input.from === undefined
      ? new Date(now).toISOString()
      : withSeconds(input.from);
  const to =
    input.to === undefined
      ? new Date(
          Date.parse(from) + (input.days ?? defaultDays) * DAY
        ).toISOString()
      : withSeconds(input.to);
  return Date.parse(to) > Date.parse(from)
    ? { from, to }
    : `to (${to}) is not after from (${from})`;
};

/** Busy intervals of any offsets as one sorted list in UTC, overlapping and touching ones merged. */
export const merged = (
  intervals: readonly { readonly start: string; readonly end: string }[]
) => {
  const spans = intervals
    .map((each) => [Date.parse(each.start), Date.parse(each.end)] as const)
    .filter(([start, end]) => Number.isFinite(start) && end > start)
    .toSorted((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of spans) {
    const last = out.at(-1);
    if (last !== undefined && start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      out.push([start, end]);
    }
  }
  return out.map(([start, end]) => ({
    end: new Date(end).toISOString(),
    start: new Date(start).toISOString(),
  }));
};
