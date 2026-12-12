import type {
  UsageSummaryBucket,
  UsageSummaryGroup,
} from "../history-contract.ts";
import { addUsageDays, usageDayStart } from "./calendar.ts";
import { covers, iso } from "./history-queries.ts";
import type { DailyReading, Interval } from "./history-queries.ts";
import type { Prices } from "./prices.ts";

const tokenNames = {
  input: "input",
  output: "output",
  cacheRead: "cache_read",
  cacheWrite: "cache_write",
  reasoning: "reasoning",
  total: "total",
} as const;

const tokenSum = (sum: bigint, known: number, requests: number) => ({
  sum: known === 0 ? null : String(sum),
  known,
  missing: requests - known,
});

export { tokenSum };

const estimate = (row: DailyReading, prices: Prices | undefined) => {
  const price = prices?.(row.lab, row.model);
  if (price === undefined || row.known === 0n) {
    return null;
  }
  const amount =
    (Number(row.uncached) * price.input +
      Number(row.output) * price.output +
      Number(row.cache_read) * (price.cache_read ?? price.input) +
      Number(row.cache_write) * (price.cache_write ?? price.input)) /
    1_000_000;
  return Number.isFinite(amount) ? amount : null;
};

const startTotals = () => ({
  requests: 0,
  failed: 0,
  limited: 0,
  known: 0,
  input: 0n,
  output: 0n,
  cache_read: 0n,
  cache_write: 0n,
  reasoning: 0n,
  total: 0n,
  amount: 0,
  priced: 0,
});
type Totals = ReturnType<typeof startTotals>;

const add = (totals: Totals, row: DailyReading, prices: Prices | undefined) => {
  totals.requests += Number(row.requests);
  totals.failed += Number(row.failed);
  totals.limited += Number(row.limited);
  totals.known += Number(row.known);
  for (const key of Object.values(tokenNames)) {
    totals[key] += row[key];
  }
  const amount = estimate(row, prices);
  if (amount !== null) {
    totals.amount += amount;
    totals.priced += Number(row.known);
  }
};

const asBucket = (
  day: string,
  totals: Totals,
  range: Interval,
  coverage: readonly Interval[],
  timeZone: string
): UsageSummaryBucket => {
  const start = usageDayStart(day, timeZone);
  const end = usageDayStart(addUsageDays(day, 1), timeZone);
  const from = Math.max(start, range.from);
  const to = Math.min(end, range.to);
  const { requests, known, priced, amount } = totals;
  const pricedAmount = priced > 0 && Number.isFinite(amount);
  return {
    at: iso(from),
    end: iso(to),
    partial: start !== from || end !== to || !covers(coverage, from, to),
    requests,
    failed: totals.failed,
    limited: totals.limited,
    details: {
      tokens: {
        input: tokenSum(totals.input, known, requests),
        output: tokenSum(totals.output, known, requests),
        cacheRead: tokenSum(totals.cache_read, known, requests),
        cacheWrite: tokenSum(totals.cache_write, known, requests),
        reasoning: tokenSum(totals.reasoning, known, requests),
        total: tokenSum(totals.total, known, requests),
      },
      apiEstimate: {
        status: pricedAmount ? "available" : "unavailable",
        amount: pricedAmount ? String(amount) : null,
        currency: "USD",
        pricedRequests: pricedAmount ? priced : 0,
        excluded: {
          unknownKind: 0,
          unknownKindValue: null,
          unpriced: requests - (pricedAmount ? priced : 0),
        },
        price: null,
      },
    },
  };
};

export const bucketGroups = (
  rows: readonly DailyReading[],
  range: Interval,
  coverage: readonly Interval[],
  prices: Prices | undefined,
  timeZone: string,
  by: "lab" | "model" | "account" | "all"
) => {
  const groups = new Map<
    string,
    { lab: string; dimension: string; days: Map<string, Totals> }
  >();
  for (const row of rows) {
    const lab = by === "all" ? "" : row.lab;
    let dimension = "";
    if (by === "model") {
      dimension = row.model;
    } else if (by === "account") {
      dimension = row.account;
    }
    const key = JSON.stringify([lab, dimension]);
    const group = groups.get(key) ?? {
      lab,
      dimension,
      days: new Map<string, Totals>(),
    };
    let totals = group.days.get(row.day);
    if (totals === undefined) {
      totals = startTotals();
      group.days.set(row.day, totals);
      groups.set(key, group);
    }
    add(totals, row, prices);
  }
  return [...groups.values()].map(({ lab, dimension, days }) => ({
    lab,
    dimension,
    buckets: [...days].map(([day, totals]) =>
      asBucket(day, totals, range, coverage, timeZone)
    ),
  }));
};

export const summaryGroups = (
  rows: readonly DailyReading[],
  range: Interval,
  coverage: readonly Interval[],
  prices: Prices | undefined,
  timeZone: string,
  by: "lab" | "model"
): UsageSummaryGroup[] =>
  bucketGroups(rows, range, coverage, prices, timeZone, by).map(
    ({ lab, dimension, buckets }) => {
      const group = { provider: lab || null, countsOnly: false, buckets };
      return by === "model" ? { ...group, model: dimension || null } : group;
    }
  );
