// What the page says of an account's limits, in words. The figures are what the service last said.
import type { listLimits } from "../../src/contracts.ts";
import { isLow, renewsAt, stillTrue } from "../../src/limit-share.ts";

type Answer = typeof listLimits.output.Type;
type Entry = Answer["accounts"][number];
type Reading = Entry["readings"][number];

/** One line of an account's limits. `low`: refused, or nearly used up. */
export interface LimitLine {
  readonly key: string;
  readonly low: boolean;
  readonly text: string;
}

const DAY = 86_400_000;
/** As the services that sell storage count it: Google's 15 GB are 15 times this. */
const GIGABYTE = 1024 ** 3;
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const gigabytes = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 1,
});
const hour = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});
const day = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
});
const dayAndHour = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  month: "short",
});

/** 15:40 today, 25 Dec, 09:00 this week, 1 Jan after that. */
export const whenSaid = (at: number, now: number): string => {
  if (new Date(at).toDateString() === new Date(now).toDateString()) {
    return hour.format(at);
  }
  return Math.abs(at - now) < 7 * DAY ? dayAndHour.format(at) : day.format(at);
};

const UNITS: Record<Reading["unit"], string> = {
  aliases: "aliases",
  bytes: "GB",
  credits: "credits",
  points: "points",
  requests: "requests",
  units: "units",
  usd: "US dollars",
};

const amountOf = (reading: Reading, amount: number) =>
  reading.unit === "bytes"
    ? gigabytes.format(amount / GIGABYTE)
    : number.format(amount);

const WINDOWS = [
  [86_400, "day"],
  [3600, "hour"],
  [60, "minute"],
  [1, "second"],
] as const;

/** an hour, every 15 minutes. */
const windowSaid = (seconds: number): string => {
  const [size, unit] =
    WINDOWS.find(([each]) => seconds >= each && seconds % each === 0) ??
    WINDOWS[3];
  const count = seconds / size;
  if (count === 1) {
    return unit === "hour" ? "an hour" : `a ${unit}`;
  }
  return `every ${number.format(count)} ${unit}s`;
};

const COUNTS = {
  all_accounts: "shared by every account",
  one_kind: "for one kind of request",
} as const;

const left = (given: Reading, now: number): string | undefined => {
  const reading = stillTrue(given, now);
  if (reading === undefined) {
    return;
  }
  const { every_seconds: every, included, limit, remaining } = reading;
  const unit = UNITS[reading.unit];
  if (remaining === undefined && reading.used !== undefined) {
    return `${amountOf(reading, reading.used)} ${unit} used · Checked ${whenSaid(reading.observed_at, now)}`;
  }
  // A limit that renewed since, or an answer without a count, still says how much there is.
  if (remaining === undefined) {
    return limit === undefined
      ? undefined
      : [
          `${amountOf(reading, limit)} ${unit}${every === undefined ? " at most" : ` ${windowSaid(every)}`}`,
          ...(reading.counts === undefined ? [] : [COUNTS[reading.counts]]),
        ].join(" · ");
  }
  const whole =
    limit ?? (included !== undefined && remaining <= included ? included : 0);
  const of = whole > 0 ? ` of ${amountOf(reading, whole)}` : "";
  const parts = [`${amountOf(reading, remaining)}${of} ${unit} left`];
  if (reading.counts !== undefined) {
    parts.push(COUNTS[reading.counts]);
  }
  if (reading.resets_at !== undefined) {
    parts.push(`Renews ${whenSaid(reading.resets_at, now)}`);
  } else if (reading.period_end !== undefined) {
    parts.push(`Period ends ${whenSaid(reading.period_end, now)}`);
  }
  parts.push(`Checked ${whenSaid(reading.observed_at, now)}`);
  return parts.join(" · ");
};

const refused = (entry: Entry, now: number): string | undefined => {
  if (entry.refused_at === undefined) {
    return;
  }
  if (entry.retry_at !== undefined) {
    return now < entry.retry_at
      ? `Too many requests. Try again after ${whenSaid(entry.retry_at, now)}.`
      : undefined;
  }
  return now < entry.refused_at + DAY
    ? `Too many requests at ${whenSaid(entry.refused_at, now)}. Retry time unknown.`
    : undefined;
};

/** Everything known of one account's limits at one service, what needs a look first. */
export const limitLines = (
  entry: Entry,
  lowPercent: number,
  now: number
): readonly LimitLine[] => {
  const refusal = refused(entry, now);
  const readings = entry.readings.flatMap((reading) => {
    const text = left(reading, now);
    return text === undefined
      ? []
      : [{ key: reading.name, low: isLow(reading, lowPercent, now), text }];
  });
  return [
    ...(refusal === undefined
      ? []
      : [{ key: "refused", low: true, text: refusal }]),
    ...readings.toSorted((a, b) => Number(b.low) - Number(a.low)),
  ];
};

/** What is said of a service whose answers never say what is left. */
export const silentWords = (
  name: string,
  { published }: Answer["services"][number]
): string =>
  published === null
    ? `${name} publishes no limit.`
    : `${name} ${published.replace(/\.$/u, "")}. It never says how much is left.`;

/** When something said of the entry stops being true, for the page to look again. */
export const changesAt = (entry: Entry): readonly number[] => [
  ...(entry.refused_at === undefined
    ? []
    : [entry.retry_at ?? entry.refused_at + DAY]),
  ...entry.readings.flatMap((reading) => renewsAt(reading) ?? []),
];
