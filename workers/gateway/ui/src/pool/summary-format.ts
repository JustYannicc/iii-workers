import { readerFormat } from "./moments.ts";
import type { Metric } from "./summary-model.ts";
import { zonedDay } from "./summary-range.ts";
import { cost, tokens } from "./usage-format.ts";

const count = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const whole = new Intl.NumberFormat("en");
const percent = new Intl.NumberFormat("en", {
  style: "percent",
  maximumFractionDigits: 0,
});

export const metricLabel: Record<Metric, string> = {
  cost: "Est. cost",
  tokens: "Tokens",
  requests: "Requests",
};

/** A known value in its metric's unit; unknown reads as a dash with a reason nearby. */
export const formatMetric = function formatMetric(
  metric: Metric,
  value: number | null
): string {
  if (value === null) {
    return "—";
  }
  if (metric === "cost") {
    return cost(value);
  }
  if (metric === "tokens") {
    return tokens(value);
  }
  return value < 10_000 ? whole.format(Math.round(value)) : count.format(value);
};

export const formatCount = (value: number) => whole.format(value);

const short = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumSignificantDigits: 3,
});
/**
 * The approved mock's short figures for tiles and axes: "$70.0k", "$778", "1.65M", "282B".
 * Unknown reads as a dash, like `formatMetric`.
 */
export const formatShort = function formatShort(
  metric: Metric,
  value: number | null
): string {
  if (value === null) {
    return "—";
  }
  const amount = Math.max(0, value);
  // The mock writes thousands in lower case: "911k", "18k".
  if (metric !== "cost") {
    return short.format(amount).replace("K", "k");
  }
  if (amount >= 1e6) {
    return `$${(amount / 1e6).toFixed(1)}M`;
  }
  if (amount >= 1e3) {
    return `$${(amount / 1e3).toFixed(1)}k`;
  }
  if (amount >= 100) {
    return `$${Math.round(amount)}`;
  }
  if (amount === 0) {
    return "$0";
  }
  return amount >= 1 ? `$${amount.toFixed(2)}` : cost(amount);
};
export const formatShare = (value: number) => percent.format(value);

/** "+12%", "−4%", or "no change"; null when there is nothing to compare with. */
export const formatDelta = function formatDelta(
  value: number | null
): string | null {
  if (value === null) {
    return null;
  }
  const rounded = Math.round(value * 100);
  if (rounded === 0) {
    return "no change";
  }
  return `${rounded > 0 ? "+" : "−"}${percent.format(Math.abs(value))}`;
};

/** An instant used as a day is interpreted in the worker's zone. A bucket date is already a day. */
export const calendarDay = (value: string, timeZone = "UTC") =>
  /^\d{4}-\d{2}-\d{2}$/u.test(value) ? value : zonedDay(value, timeZone);

/** UTC is only a neutral anchor for the calendar date returned by the worker. */
const bucketInstant = (day: string) => new Date(`${day}T12:00:00Z`);
const bucketFormatter = (
  options: Intl.DateTimeFormatOptions,
  locale = readerFormat.locale
) =>
  new Intl.DateTimeFormat(locale, {
    ...options,
    calendar: "gregory",
    timeZone: "UTC",
  });
const dayAndMonth: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
};

export const formatBucketDay = (
  day: string,
  options: Intl.DateTimeFormatOptions,
  locale?: string
) => bucketFormatter(options, locale).format(bucketInstant(day));

export const formatBucketRange = (
  first: string,
  last: string,
  locale?: string
) =>
  bucketFormatter(dayAndMonth, locale)
    .formatRange(bucketInstant(first), bucketInstant(last))
    .replaceAll(/\s*–\s*/gu, "–");

export const formatDay = (day: string, timeZone?: string) =>
  formatBucketDay(calendarDay(day, timeZone), { dateStyle: "short" });
export const formatWeekday = (day: string) =>
  formatBucketDay(day, { weekday: "short" });
export const formatDayMonth = (
  day: string,
  timeZone?: string,
  locale?: string
) => formatBucketDay(calendarDay(day, timeZone), dayAndMonth, locale);
export const formatMonth = (
  day: string,
  month: "long" | "short" = "long",
  timeZone?: string
) => formatBucketDay(calendarDay(day, timeZone), { month });

export const plural = (n: number, one: string, many: string) =>
  `${formatCount(n)} ${n === 1 ? one : many}`;
