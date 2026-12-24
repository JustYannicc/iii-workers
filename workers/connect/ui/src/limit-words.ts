// What the page says of an account's limits, in words. The figures are what the service last said.
import type { listLimits } from "../../src/contracts.ts";
import {
  isLow,
  isUndated,
  renewsAt,
  shareLeft,
  stillTrue,
} from "../../src/limit-share.ts";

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

/** 90 of 3,000 credits left. */
const amountLeft = (reading: Reading, remaining: number): string => {
  const { included, limit } = reading;
  const whole =
    limit ?? (included !== undefined && remaining <= included ? included : 0);
  const of = whole > 0 ? ` of ${amountOf(reading, whole)}` : "";
  return `${amountOf(reading, remaining)}${of} ${UNITS[reading.unit]} left`;
};

/** Whose limit it is, where it is not the account's own, and when it renews. */
const aboutLimit = (reading: Reading, now: number): readonly string[] => {
  const { counts, period_end: end, resets_at: resets } = reading;
  const whose = counts === undefined ? [] : [COUNTS[counts]];
  if (resets !== undefined) {
    return [...whose, `Renews ${whenSaid(resets, now)}`];
  }
  return end === undefined
    ? whose
    : [...whose, `Period ends ${whenSaid(end, now)}`];
};

const left = (given: Reading, now: number): string | undefined => {
  const reading = stillTrue(given, now);
  if (reading === undefined) {
    return;
  }
  const { every_seconds: every, limit, remaining } = reading;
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
  return [
    amountLeft(reading, remaining),
    ...aboutLimit(reading, now),
    `Checked ${whenSaid(reading.observed_at, now)}`,
  ].join(" · ");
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

/** A limit that renews sooner, or a refusal that ends sooner, is over before anybody acts on it. */
const SOON = 600_000;
/** How long a refusal that names no end is news on the row. The menu has it for a day. */
const FRESH = 3_600_000;

/** Whether a refusal is worth the row: it lasts, or it only just happened and names no end. */
const isWorthTheRow = (
  { refused_at: at = 0, retry_at: end }: Entry,
  now: number
) => (end === undefined ? now - at < FRESH : end - at >= SOON);

/** What stops an account first: the share it has left, none while it is refused, and in words. */
export interface Stop {
  readonly left: number;
  readonly text: string;
}

/**
 * The one thing an account's row says of its limits at one service, while there is one: that it was
 * refused, or what is left of the limit that has the least. Nothing of a figure a day old: connect
 * asks after every account more often than that.
 */
export const firstStop = (
  entry: Entry,
  lowPercent: number,
  now: number
): Stop | undefined => {
  const refusal = refused(entry, now);
  if (refusal !== undefined && isWorthTheRow(entry, now)) {
    return { left: -1, text: refusal };
  }
  const [least] = entry.readings
    .flatMap((reading) => {
      const { observed_at: at, remaining } = reading;
      const share = shareLeft(reading, now);
      return remaining !== undefined &&
        share !== undefined &&
        isLow(reading, lowPercent, now) &&
        !isUndated(reading) &&
        now - at < DAY &&
        (renewsAt(reading) ?? Infinity) - at >= SOON
        ? [{ reading, remaining, share }]
        : [];
    })
    .toSorted((a, b) => a.share - b.share);
  if (least === undefined) {
    return undefined;
  }
  const { reading, remaining, share } = least;
  return {
    left: share,
    // A date can end with a full stop of its own: 20. Jan.
    text: [amountLeft(reading, remaining), ...aboutLimit(reading, now)]
      .join(" · ")
      .replace(/\.?$/u, "."),
  };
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
