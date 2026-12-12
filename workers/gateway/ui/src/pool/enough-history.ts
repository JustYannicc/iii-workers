import type { CapacityForecast } from "../../../src/history-contract.ts";
import type { PoolUsageSummaryResult } from "./pool-types.ts";
import { formatDayMonth, plural } from "./summary-format.ts";
import { calendarDays } from "./summary-model.ts";
import { zonedDay } from "./summary-range.ts";

/** Limit refusals in the answered range: how often, on how many days, and from when to when. */
const limitRefusals = function limitRefusals(
  summary: PoolUsageSummaryResult | undefined,
  lab: string
) {
  if (summary === undefined) {
    return null;
  }
  const days = new Map<string, number>();
  for (const group of summary.daily) {
    if (group.provider === lab) {
      for (const bucket of group.buckets) {
        if (bucket.limited > 0) {
          const day = zonedDay(bucket.at, summary.timezone);
          days.set(day, (days.get(day) ?? 0) + bucket.limited);
        }
      }
    }
  }
  const sorted = [...days.keys()].toSorted();
  const [first] = sorted;
  if (first === undefined) {
    return null;
  }
  return {
    count: [...days.values()].reduce((sum, value) => sum + value, 0),
    days: days.size,
    first,
    last: sorted.at(-1) ?? first,
  };
};

export const refusalText = function refusalText(
  summary: PoolUsageSummaryResult | undefined,
  lab: string,
  name: string
) {
  const refusals = limitRefusals(summary, lab);
  if (refusals === null) {
    return null;
  }
  const span =
    refusals.first === refusals.last
      ? formatDayMonth(refusals.first)
      : `${formatDayMonth(refusals.first)} – ${formatDayMonth(refusals.last)}`;
  return `From history: ${name} hit a limit ${plural(refusals.count, "time", "times")} on ${plural(refusals.days, "day", "days")} (${span}).`;
};

// The usage forecast calls a lab too little used below this many requests in its last 30 days
// (src/pool/usage-forecast.ts); the sentence states that rule rather than another window's count.
const enoughUse = { requests: 1000, days: 30 };

export const notEnoughUseText = function notEnoughUseText(
  summary: PoolUsageSummaryResult,
  lab: string
) {
  const days = calendarDays(summary.from, summary.to, summary.timezone);
  if (days.length < enoughUse.days) {
    return `Fewer than ${plural(enoughUse.requests, "request", "requests")} in the last ${enoughUse.days} days.`;
  }
  const recent = new Set(days.slice(-enoughUse.days));
  const requests = summary.daily
    .filter((group) => group.provider === lab)
    .flatMap((group) => group.buckets)
    .filter((bucket) => recent.has(zonedDay(bucket.at, summary.timezone)))
    .reduce((sum, bucket) => sum + bucket.requests, 0);
  return `${plural(requests, "request", "requests")} in the last ${enoughUse.days} days.`;
};

// The server's MIN_PATTERN_WEEKS: a weekly forecast needs this many completed weeks of readings.
const patternWeeks = 2;

/**
 * What an unestimated forecast waits for, in plain words. The pool sends each reason as its own
 * sentence (src/pool/capacity/overview.ts `reasonText`); older replies send the bare code.
 */
const waits = new Map([
  [
    "An account balance is missing, or its limit reset since it was read.",
    "a reading from every account",
  ],
  [
    "Some hours have too little comparable coverage to train the forecast.",
    "a full week of readings without gaps",
  ],
  [
    "Some account readings are missing from the demand history.",
    "readings that cover every account",
  ],
  ["The current week is still in progress.", "this week to finish"],
  [
    "A usable account has no observed reset time.",
    "every account's reset time",
  ],
  [
    "An account cannot currently serve requests.",
    "every account to serve again",
  ],
  [
    "There are not enough held-out weeks to check the forecast yet.",
    "more weeks of readings to check the forecast against",
  ],
  [
    "An active account has no observed quota-window inventory.",
    "a limit reading from every account",
  ],
  ["missing-account-reading", "a reading from every account"],
  ["history-gap", "a full week of readings without gaps"],
  ["partial-account-coverage", "readings that cover every account"],
  ["incomplete-current-week", "this week to finish"],
  ["missing-reset-time", "every account's reset time"],
  ["unhealthy-account", "every account to serve again"],
  [
    "backtest-insufficient",
    "more weeks of readings to check the forecast against",
  ],
  ["unobserved-account-window", "a limit reading from every account"],
]);

/** What an unestimated forecast still waits for, from the forecast's own state. */
export const waitingFor = function waitingFor(
  forecasts: readonly CapacityForecast[]
) {
  if (forecasts.length === 0) {
    return `Waiting for limit readings: the forecast starts after ${patternWeeks} full weeks of them.`;
  }
  const weeks = Math.max(
    ...forecasts.map((entry) => entry.history.completedWeeks)
  );
  if (weeks < patternWeeks) {
    const more = patternWeeks - weeks;
    return `Waiting for ${more === 1 ? "1 more full week" : `${more} more full weeks`} of limit readings; ${weeks} of ${patternWeeks} so far.`;
  }
  const reasons = forecasts.flatMap((entry) => entry.reasons);
  const so = `${plural(weeks, "full week", "full weeks")} of readings so far.`;
  for (const reason of reasons) {
    const words = waits.get(reason);
    if (words !== undefined) {
      return `Waiting for ${words}; ${so}`;
    }
  }
  // A reason this page has no wording for is the pool's own sentence, which is already plain.
  return reasons[0] === undefined ? so : `${reasons[0]} ${so}`;
};
