// Offline only. Keep the identities used for matching inside the comparison.
import { nextBoundary } from "./calendar.ts";
import { addLocalDays, aggregateHistory, weekStart } from "./history.ts";
import type { EpochRange, OperationalBucket } from "./history.ts";
import {
  buildPlan,
  enrolledAt,
  orderedReadings,
  planSignature,
} from "./planning.ts";
import type { Evidence } from "./planning.ts";
import type { PolicyValues } from "./policy.ts";
import { reserveGap, usageOf } from "./projection.ts";
import type { Reading, WindowReading } from "./readings.ts";
import { observedReplay, routeKey } from "./replay.ts";

const minute = 60_000;
const quarter = 15 * minute;
type Observations = Omit<Evidence, "policy">;

// A sealed quarter contains either one idle row or one total per provider.
// No attempt to establish the provenance of the supplied synthetic rows.
const completeCounters = (
  counters: readonly OperationalBucket[],
  range: EpochRange
) => {
  const seen = new Map<number, Set<string>>();
  for (const row of counters) {
    const { bucket, provider, requests, failures, blocked, throttles } = row;
    const values = [requests, failures, blocked, throttles];
    const group = seen.get(bucket) ?? new Set<string>();
    if (
      bucket % quarter !== 0 ||
      values.some((n) => !Number.isSafeInteger(n) || n < 0) ||
      failures > requests ||
      blocked > failures ||
      group.has(provider) ||
      group.has("") ||
      (provider === "" && (group.size > 0 || values.some((n) => n !== 0)))
    ) {
      return false;
    }
    group.add(provider);
    seen.set(bucket, group);
  }
  return seen.size === (range.to - range.from) / quarter;
};

// The first observation must continue the old balance or start a
// verified new cycle. A debit across this boundary cannot be attributed.
const openingBalance = (window: WindowReading, from: number) => {
  const { resetAt, cadence, periodMs, limit } = window;
  if (resetAt === null || limit === null || !cadence || periodMs === null) {
    return;
  }
  if (resetAt > from) {
    return { resetAt, remaining: window.remaining };
  }
  const next =
    cadence === "fixed"
      ? resetAt + periodMs
      : nextBoundary(resetAt, cadence, window.timeZone);
  return { resetAt: next, remaining: limit };
};

const inventory = (last: Reading, provider: string, from: number) => {
  const routes = last.routes.filter((route) => route.provider === provider);
  const accounts = Map.groupBy(routes, (route) => route.account);
  const plans = new Set<string>();
  const openings = new Map<string, ReturnType<typeof openingBalance>>();
  const units = new Set<string>();
  for (const account of accounts.values()) {
    plans.add(planSignature(account));
    if (new Set(account.map((row) => row.model)).size !== account.length) {
      return;
    }
  }
  // The planner scales every peak by the healthy account count. This
  // comparison needs equivalent independent quotas in one common unit.
  for (const route of routes) {
    if (route.billing !== "quota") {
      return;
    }
    for (const w of route.windows) {
      if (w.shared || w.kind !== "quota" || openings.has(w.bucket)) {
        return;
      }
      units.add(w.unit);
      openings.set(w.bucket, openingBalance(w, from));
    }
  }
  const [unit] = units;
  if (
    unit === undefined ||
    unit === "" ||
    units.size !== 1 ||
    plans.size !== 1
  ) {
    return;
  }
  return {
    keys: new Set(routes.map(routeKey)),
    accounts: accounts.size,
    unit,
    openings,
  };
};

type Inventory = NonNullable<ReturnType<typeof inventory>>;

const matches = (
  history: readonly Reading[],
  provider: string,
  expected: Inventory,
  checkOpening: boolean
) => {
  const seen = new Map<string, Reading>();
  for (const reading of history) {
    let count = 0;
    for (const route of reading.routes) {
      if (route.provider !== provider) {
        continue;
      }
      const key = routeKey(route);
      if (
        !route.connected ||
        !route.healthy ||
        !expected.keys.has(key) ||
        seen.get(key) === reading
      ) {
        return false;
      }
      seen.set(key, reading);
      count += 1;
      for (const w of route.windows) {
        if (
          w.limit === null ||
          w.remaining > w.limit ||
          w.resetAt === null ||
          w.resetAt <= reading.at
        ) {
          return false;
        }
        if (checkOpening && reading === history[0]) {
          const opening = expected.openings.get(w.bucket);
          if (
            opening?.resetAt !== w.resetAt ||
            opening.remaining !== w.remaining
          ) {
            return false;
          }
        }
      }
    }
    if (count !== expected.keys.size) {
      return false;
    }
  }
  return true;
};

const observations = (source: Observations, range: EpochRange) => {
  const { from, to } = range;
  const { history, conflict } = orderedReadings(
    source.history.filter((row) => row.at >= from && row.at < to)
  );
  const counters = source.counters.filter(
    (row) => row.bucket >= from && row.bucket < to
  );
  if (
    conflict ||
    history.length !== (to - from) / minute ||
    history.some((row, i) => row.at !== from + i * minute) ||
    !completeCounters(counters, range)
  ) {
    return;
  }
  const roster = {
    since: source.roster.since,
    intervals: source.roster.intervals
      .filter((row) => row.from < to)
      .map((row) => ({
        ...row,
        to: row.to !== null && row.to >= to ? null : row.to,
      })),
  };
  return { history, counters, roster };
};

interface Forecast extends EpochRange {
  readonly forecastAt: number;
  readonly forecastHeadcount: number;
  readonly unit: string;
  readonly predictedPeakGap: number;
}

const comparison =
  (
    forecast: Forecast,
    provider: string,
    expected: Inventory,
    { reserve, zone, weekStartsOn }: PolicyValues
  ) =>
  (source: Observations) => {
    if (!Number.isSafeInteger(source.now) || source.now < forecast.to) {
      return;
    }
    const held = observations(source, forecast);
    if (!held || !matches(held.history, provider, expected, true)) {
      return;
    }
    const [week] = aggregateHistory({
      now: forecast.to,
      periodCount: 1,
      coincident: true,
      providers: [],
      timezone: zone,
      weekStartsOn,
      enrollment: held.roster,
      operations: held.counters,
      readings: held.history,
    }).periods;
    const period = week?.providers[provider];
    if (
      week?.from !== forecast.from ||
      week.to !== forecast.to ||
      period?.complete !== true ||
      period.personWeeks <= 0 ||
      period.resetsAmbiguous ||
      period.unknownLimit ||
      period.blockedWorkUnquantified ||
      !observedReplay(held.history, provider, enrolledAt(held.roster))
    ) {
      return;
    }
    let actualPeakGap = 0;
    for (const peak of period.peaks) {
      if (peak.capacityPerAccount === null) {
        return;
      }
      actualPeakGap = Math.max(
        actualPeakGap,
        reserveGap(
          usageOf(peak),
          peak.capacityPerAccount,
          expected.accounts,
          reserve
        )
      );
    }
    return {
      ...forecast,
      actualPersonWeeks: period.personWeeks,
      actualPeakGap,
    };
  };

const trainingWeeks = (
  source: Observations,
  from: number,
  { zone, weekStartsOn }: PolicyValues
) => {
  const earliest = addLocalDays(from, -28, zone);
  let start = from;
  for (const row of source.history) {
    if (row.at >= earliest && row.at < start) {
      start = row.at;
    }
  }
  if (
    source.roster.since > start ||
    weekStart(start, zone, weekStartsOn) !== start ||
    start > addLocalDays(from, -14, zone)
  ) {
    return;
  }
  return observations(source, { from: start, to: from });
};

// The caller attests when this whole policy, including its price list,
// was captured. Catalog freshness alone cannot date a reserve or calendar.
type PriorPolicy = PolicyValues & { readonly capturedAt: number };

const knownBefore = (prior: PriorPolicy, provider: string, from: number) => {
  const prices = prior.prices.filter((price) => price.provider === provider);
  const priceAt = prices[0]?.priceAsOf;
  return (
    Number.isSafeInteger(prior.capturedAt) &&
    prior.capturedAt < from &&
    prices.length === 1 &&
    priceAt !== undefined &&
    priceAt !== null &&
    Number.isSafeInteger(priceAt) &&
    priceAt <= prior.capturedAt
  );
};

// Require the policy snapshot known before the forecast origin. The source
// can contain later data, including a roster change at the boundary.
export const predictWeek = (
  source: Observations,
  provider: string,
  from: number,
  prior: PriorPolicy
) => {
  if (
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(source.now) ||
    source.now < from ||
    !knownBefore(prior, provider, from)
  ) {
    return;
  }
  const { zone, weekStartsOn } = prior;
  if (weekStart(from, zone, weekStartsOn) !== from) {
    return;
  }
  const training = trainingWeeks(source, from, prior);
  const last = training?.history.at(-1);
  if (!training || !last) {
    return;
  }
  const expected = inventory(last, provider, from);
  if (!expected || !matches(training.history, provider, expected, false)) {
    return;
  }
  const { projection } = buildPlan(
    { ...training, now: from, policy: prior },
    []
  );
  const [current] = projection.stages;
  const plan = current?.providers.find((row) => row.provider === provider);
  if (
    !current ||
    plan?.quality !== "ready" ||
    plan.peakGap === null ||
    !observedReplay(training.history, provider, enrolledAt(training.roster))
  ) {
    return;
  }
  const forecast = Object.freeze({
    from,
    to: addLocalDays(from, 7, zone),
    forecastAt: last.at,
    forecastHeadcount: current.headcount,
    predictedPeakGap: plan.peakGap,
    unit: expected.unit,
  });
  return { forecast, compare: comparison(forecast, provider, expected, prior) };
};

// The last balance closes the last minute, but membership and operational
// counters belong to the half-open range. Keep the same checks as calibration.
export const quotaSeries = (
  source: Observations,
  range: EpochRange,
  provider: string
) => {
  const period = observations(source, range);
  const first = period?.history[0];
  if (!period || !first) {
    return;
  }
  const expected = inventory(first, provider, range.from);
  const closing = orderedReadings(
    source.history.filter((row) => row.at === range.to)
  );
  const [last] = closing.history;
  if (!expected || !last || last.unavailable === true || closing.conflict) {
    return;
  }
  const prior = orderedReadings(
    source.history.filter((row) => row.at === range.from - minute)
  );
  if (prior.conflict || prior.history[0]?.unavailable === true) {
    return;
  }
  const history = [...prior.history, ...period.history, last];
  if (!matches(history, provider, expected, false)) {
    return;
  }
  return { ...period, history };
};
