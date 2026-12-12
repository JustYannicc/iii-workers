import type {
  UsageForecast,
  UsageMiss,
} from "../../../src/history-contract.ts";
import { formatBucketRange, formatDayMonth, plural } from "./summary-format.ts";
import type { Metric } from "./summary-model.ts";
import { zonedDay } from "./summary-range.ts";

export type ChipTone = "ok" | "warn" | "unknown";

// The words "Where it's heading" reads, from the producer's forecast alone. Nothing here invents a
// figure: a range the producer withheld is left out, and an unknown value says why.

export const historyAwareForecastLabel = (label: string, hasHistory: boolean) =>
  label === "Learning" && hasHistory ? "Unavailable" : label;

/** The mock's confidence chip: its three levels, "Not enough use" and "Learning". */
export const confidenceChip = function confidenceChip(
  forecast: UsageForecast | undefined
): { readonly label: string; readonly tone: ChipTone } | null {
  if (forecast === undefined) {
    return null;
  }
  if (forecast.status === "available") {
    return {
      label: `${forecast.confidence} confidence`,
      tone: forecast.confidence === "Low" ? "warn" : "ok",
    };
  }
  if (forecast.reason === "insufficient-use") {
    return { label: "Not enough use", tone: "unknown" };
  }
  if (forecast.reason === "insufficient-history") {
    return { label: "Learning", tone: "unknown" };
  }
  return null;
};

/**
 * A held-out week that came in under a tenth of what the method predicted (the median of the four
 * weeks before it) was near empty. Its miss share, measured against that tiny week, would read
 * above 900% and say nothing, so the sentence says it missed a near-empty week instead.
 */
const nearEmpty = (miss: UsageMiss) => miss.actual * 10 < miss.predicted;

type Phrase =
  | { readonly kind: "share"; readonly text: string }
  | { readonly kind: "empty" };

const phrase = function phrase(miss: UsageMiss): Phrase {
  if (miss.share === null || nearEmpty(miss)) {
    return { kind: "empty" };
  }
  return { kind: "share", text: `${Math.round(miss.share * 100)}%` };
};

/** "On the last 2 weeks this method was off by 20% and 22%." from the producer's back-test. */
export const missSentence = function missSentence(
  misses: readonly UsageMiss[]
) {
  const last = misses.slice(-2).map(phrase);
  if (last.length === 0) {
    return "It hasn't been checked against a past week yet.";
  }
  const lead = last.length === 1 ? "On the last week" : "On the last 2 weeks";
  if (last.every((entry) => entry.kind === "share")) {
    return `${lead} this method was off by ${last.map((entry) => entry.text).join(" and ")}.`;
  }
  if (last.every((entry) => entry.kind === "empty")) {
    return `${lead} this method missed ${last.length === 1 ? "a near-empty week" : "two near-empty weeks"}.`;
  }
  const verbs = last.map((entry) =>
    entry.kind === "share"
      ? `was off by ${entry.text}`
      : "missed a near-empty week"
  );
  return `${lead} this method ${verbs.join(" and ")}.`;
};

const dayMs = 86_400_000;
const shift = (day: string, days: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + days * dayMs)
    .toISOString()
    .slice(0, 10);
const monday = (day: string) =>
  shift(day, -((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7));

const unknownValue: Record<Metric, string> = {
  cost: "unknown cost",
  tokens: "unknown tokens",
  requests: "unknown request totals",
};

/**
 * What a learning forecast waits for, from its own state. It learns from the last 4 full weeks, so
 * the newest week with a gap must leave that window: the first forecast can come on the Monday 5
 * weeks after that week starts. The count includes the current week, which still has to finish.
 */
export const learningSentence = function learningSentence(
  forecast: Extract<UsageForecast, { status: "unavailable" }>,
  metric: Metric,
  locale?: string
) {
  const gap = [...(forecast.historyGaps ?? [])]
    .toSorted((a, b) => a.week.localeCompare(b.week))
    .at(-1);
  if (gap === undefined) {
    return "It learns from the last 4 full weeks, all of them recorded.";
  }
  const thisMonday = monday(zonedDay(forecast.calculatedAt, forecast.timezone));
  const due = shift(gap.week, 35);
  const weeks = Math.max(
    1,
    Math.round(
      (Date.parse(`${due}T12:00:00Z`) - Date.parse(`${thisMonday}T12:00:00Z`)) /
        (7 * dayMs)
    )
  );
  const reasons = [
    gap.missingDays.length > 0 &&
      plural(
        gap.missingDays.length,
        "day with no records",
        "days with no records"
      ),
    gap.unknownDays.length > 0 &&
      `${plural(gap.unknownDays.length, "day", "days")} with ${unknownValue[metric]}`,
  ].filter(Boolean);
  return `Needs ${plural(weeks, "more full week", "more full weeks")} of records: it learns from the last 4 full weeks, and the week of ${formatDayMonth(gap.week, undefined, locale)} has ${reasons.join(" and ")}.`;
};

/** The plain sentence under a forecast row's chip. */
export const forecastSentence = function forecastSentence(
  forecast: UsageForecast | undefined,
  metric: Metric,
  scope: "all" | "lab",
  warning?: string
) {
  if (forecast === undefined) {
    return warning ?? "No forecast for this lab.";
  }
  if (forecast.status === "available") {
    return [
      scope === "all" ? "Your total, every lab and account included." : null,
      missSentence(forecast.misses),
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (forecast.reason === "insufficient-use") {
    return "Too little use in the last 30 days. Nothing to forecast.";
  }
  if (forecast.reason === "insufficient-history") {
    return learningSentence(forecast, metric);
  }
  return "This history can't be forecast.";
};

const leftOut: Record<Metric, string> = {
  cost: "without a price",
  tokens: "without token counts",
  requests: "without a record",
};

/**
 * The method footnote, stating only what `src/pool/usage-forecast.ts` does: the median of the last
 * 4 full weeks, a day-of-week shape summed over those same weeks, a range from the back-test's
 * recent misses, and High only after 8 held-out weeks within 15%. The summary keeps a forecast Low
 * while any request lacks the metric or its history is unproven, hence "from complete records".
 */
export const methodNote = function methodNote(
  forecast: Extract<UsageForecast, { status: "available" }>,
  metric: Metric,
  calculated: string
) {
  const excluded = forecast.coverage.excludedRequests;
  return [
    "Method: the median of the last 4 full weeks, shaped by your usual day of the week in those weeks.",
    "The range is as wide as the method's recent misses.",
    "It turns High after 8 weeks each forecast within 15%, from complete records.",
    excluded > 0
      ? `${plural(excluded, "request", "requests")} ${leftOut[metric]} ${excluded === 1 ? "is" : "are"} left out.`
      : null,
    `Calculated ${calculated}.`,
  ]
    .filter(Boolean)
    .join(" ");
};

export const weekSpan = function weekSpan(
  from: string,
  through: string,
  locale?: string
) {
  const last = shift(through.slice(0, 10), -1);
  const first = from.slice(0, 10);
  if (last < first) {
    return null;
  }
  return first.slice(0, 7) === last.slice(0, 7)
    ? formatBucketRange(first, last, locale)
    : `${formatDayMonth(first, undefined, locale)} – ${formatDayMonth(last, undefined, locale)}`;
};

export interface WeekBar {
  readonly week: string;
  /** The held-out week's recorded total; null when the back-test has no such week. */
  readonly value: number | null;
  /** Inside the 4 weeks the current forecast learns from. */
  readonly training: boolean;
}

/**
 * The row's weekly bars: up to 7 recent weeks from the producer's back-test, then this week and
 * next as forecasts. A week the back-test skipped stays an empty slot, never a zero.
 */
export const weekBars = function weekBars(
  forecast: Extract<UsageForecast, { status: "available" }>
) {
  const thisMonday = monday(forecast.thisWeek.from.slice(0, 10));
  const byWeek = new Map(
    forecast.misses.map((miss) => [miss.week, miss.actual])
  );
  const training = new Set(forecast.trainingWeeks);
  const earliest = forecast.misses[0]?.week ?? thisMonday;
  const bars: WeekBar[] = [];
  for (let back = 7; back >= 1; back -= 1) {
    const week = shift(thisMonday, -7 * back);
    if (week < earliest) {
      continue;
    }
    bars.push({
      week,
      value: byWeek.get(week) ?? null,
      training: training.has(week),
    });
  }
  const max = Math.max(
    ...bars.map((bar) => bar.value ?? 0),
    ...[forecast.thisWeek, forecast.nextWeek].flatMap((week) => [
      week.high ?? week.median ?? 0,
      week.actual ?? 0,
    ])
  );
  return { bars, max };
};
