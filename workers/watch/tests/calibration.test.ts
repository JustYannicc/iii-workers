import assert from "node:assert/strict";

import { test } from "vitest";

import { predictWeek } from "../src/calibration.ts";
import { buildPlan } from "../src/planning.ts";
import type { Evidence } from "../src/planning.ts";
import type { RouteReading } from "../src/readings.ts";
import { actual, complete, past, snapshot } from "./calibration-data.ts";
import {
  day,
  duplicate,
  from,
  minute,
  provider,
  sample,
  start,
  week,
} from "./planning-data.ts";

const forecast = (source: Evidence) =>
  predictWeek(source, provider, from, snapshot);
const locked = forecast(past);
assert.ok(locked);

test("freeze the forecast before the first sample, price and membership change of the next week", () => {
  assert.deepEqual(locked.forecast, {
    from,
    to: from + week,
    forecastAt: from - minute,
    forecastHeadcount: 4,
    predictedPeakGap: 5,
    unit: "tokens",
  });
  const future = {
    ...complete,
    policy: { ...complete.policy, prices: [], reserve: 0.9 },
    history: [...complete.history, sample(from, 500, 100)],
    counters: [
      ...complete.counters,
      {
        bucket: from,
        provider,
        blocked: 12,
        requests: 0,
        throttles: 0,
        failures: 0,
      },
    ],
    roster: {
      ...complete.roster,
      intervals: [
        { team: "team", from: start, to: from, enrolled: 4 },
        { team: "team", from, to: null, enrolled: 35 },
      ],
    },
  };
  assert.deepEqual(forecast(future)?.forecast, locked.forecast);
  assert.equal(
    predictWeek(complete, provider, from, {
      ...complete.policy,
      capturedAt: from - minute,
    }),
    undefined
  );
  assert.equal(
    predictWeek(complete, provider, from + minute, snapshot),
    undefined
  );
});

test("compare the closed week independently of a newly fitted plan and hypothetical cohorts", () => {
  const result = locked.compare(complete);
  assert.deepEqual(result, {
    ...locked.forecast,
    actualPersonWeeks: 24 / 7,
    actualPeakGap: 15,
  });
  assert.deepEqual(locked.compare(actual), result);
  const plan = buildPlan(complete, [1]).projection;
  assert.equal(plan.stages[0]?.providers[0]?.peakGap, 15);
  assert.equal(plan.stages[1]?.headcount, 4);
  assert.ok(!JSON.stringify(plan).includes("calibration"));
  assert.equal(locked.forecast.predictedPeakGap, 5);
  assert.equal(locked.compare({ ...actual, now: actual.now - 1 }), undefined);
});

const paired = (source: Evidence) => ({
  ...source,
  history: source.history.map(duplicate),
});

test("two independent accounts contribute to the same peak", () => {
  const pair = forecast(paired(past));
  assert.equal(pair?.forecast.predictedPeakGap, 10);
  assert.equal(pair?.compare(paired(actual))?.actualPeakGap, 30);
  assert.equal(pair?.compare(actual), undefined);
});

const disrupted = (
  source: Evidence,
  update: (r: RouteReading) => RouteReading
) => ({
  ...source,
  history: source.history.map((row, i) =>
    i === 50 ? { ...row, routes: row.routes.map(update) } : row
  ),
});

test("incomplete or ambiguous samples withhold both a forecast and its comparison", () => {
  for (const source of [past, actual]) {
    const [first] = source.history;
    const [counter] = source.counters;
    assert.ok(first && counter);
    for (const changed of [
      { ...source, history: source.history.slice(1) },
      { ...source, history: source.history.slice(0, -1) },
      { ...source, history: source.history.filter((_, i) => i !== 100) },
      { ...source, history: [...source.history, { ...first, routes: [] }] },
      { ...source, counters: source.counters.slice(0, -1) },
      { ...source, counters: [...source.counters, counter] },
      {
        ...source,
        counters: [
          { ...counter, provider, blocked: 1 },
          ...source.counters.slice(1),
        ],
      },
      { ...source, roster: { ...source.roster, intervals: [] } },
      disrupted(source, (route) => ({ ...route, account: "another" })),
      disrupted(source, (route) => ({ ...route, healthy: false })),
      disrupted(source, (route) => ({ ...route, maxStreams: 1 })),
      disrupted(source, (route) => ({
        ...route,
        windows: route.windows.map((w) => ({
          ...w,
          observedAt: w.observedAt - 2 * minute,
        })),
      })),
      disrupted(source, (route) => ({
        ...route,
        windows: route.windows.map((w) => ({ ...w, unit: "requests" })),
      })),
      disrupted(source, (route) => ({
        ...route,
        windows: route.windows.map((w) => ({
          ...w,
          resetAt: w.observedAt + day,
        })),
      })),
    ]) {
      assert.equal(
        source === past ? forecast(changed) : locked.compare(changed),
        undefined
      );
    }
  }
});

test("a debit missing from the opening observation cannot masquerade as idle", () => {
  const history = actual.history.map((row) => ({
    ...row,
    routes: row.routes.map((route) => ({
      ...route,
      windows: route.windows.map((w) => ({
        ...w,
        remaining:
          w.remaining - Number(w.bucket === "weekly" || row.at < from + day),
      })),
    })),
  }));
  assert.equal(locked.compare({ ...actual, history }), undefined);
});

test("do not drop an unverified first week from a longer training set", () => {
  const prior = {
    ...complete.policy,
    capturedAt: complete.now - minute,
    prices: complete.policy.prices.map((p) => ({
      ...p,
      priceAsOf: complete.now - minute,
    })),
  };
  const late = {
    ...complete,
    roster: { ...complete.roster, since: start + week },
  };
  assert.equal(predictWeek(late, provider, complete.now, prior), undefined);
});

test("a later policy or roster cannot retune a completed comparison", () => {
  const prior = {
    ...snapshot,
    prices: snapshot.prices.map((price) => ({ ...price })),
  };
  const prediction = predictWeek(past, provider, from, prior);
  assert.ok(prediction);
  prior.reserve = 0.8;
  prior.zone = "UTC";
  prior.weekStartsOn = 0;
  prior.capturedAt = actual.now;
  prior.prices.length = 0;
  const later = {
    ...actual,
    now: actual.now + week,
    history: [...actual.history.toReversed(), sample(actual.now, 700, 90)],
    counters: [...actual.counters, ...past.counters],
    roster: {
      ...actual.roster,
      intervals: [
        ...actual.roster.intervals,
        { team: "future", from: actual.now, to: null, enrolled: 100 },
      ],
    },
  };
  assert.deepEqual(prediction.compare(later), locked.compare(actual));
  assert.deepEqual(Object.keys(prediction).toSorted(), ["compare", "forecast"]);
  assert.equal(
    JSON.stringify(prediction),
    JSON.stringify({ forecast: locked.forecast })
  );
});

test("accept identical minutes but reject conflicting quarters, roster gaps and overlapping membership", () => {
  const [first] = actual.history;
  const [counter] = actual.counters;
  const [team] = actual.roster.intervals;
  assert.ok(first && counter && team);
  assert.deepEqual(
    locked.compare({ ...actual, history: [...actual.history, first] }),
    locked.compare(actual)
  );
  assert.equal(
    locked.compare({
      ...actual,
      counters: [...actual.counters, { ...counter, provider, requests: 1 }],
    }),
    undefined
  );
  assert.equal(
    locked.compare({
      ...actual,
      roster: { ...actual.roster, intervals: [team] },
    }),
    undefined
  );
  assert.equal(
    locked.compare({
      ...actual,
      roster: {
        ...actual.roster,
        intervals: [...actual.roster.intervals, team],
      },
    }),
    undefined
  );
});

const rewrite = (
  source: Evidence,
  transform: (route: RouteReading) => RouteReading
) => ({
  ...source,
  history: source.history.map((row) => ({
    ...row,
    routes: row.routes.map(transform),
  })),
});

const mixed = (r: RouteReading) => ({
  ...r,
  windows: r.windows.map((w) =>
    w.bucket === "short" ? { ...w, unit: "requests" } : w
  ),
});

test("a same-sized replacement or a changed unit cannot inherit the comparison", () => {
  assert.equal(
    locked.compare(rewrite(actual, (r) => ({ ...r, account: "replacement" }))),
    undefined
  );
  assert.equal(forecast(rewrite(past, mixed)), undefined);
  assert.equal(locked.compare(rewrite(actual, mixed)), undefined);
  assert.equal(
    locked.compare(
      rewrite(actual, (r) => ({
        ...r,
        windows: r.windows.map((w) => ({ ...w, unit: "basis_points" })),
      }))
    ),
    undefined
  );
});

test("the held-out week ends at local midnight even when it lasts 167 hours", () => {
  const origin = Date.parse("2026-03-22T23:00:00Z");
  const end = Date.parse("2026-03-29T22:00:00Z");
  const offset = origin - from;
  const policy = {
    ...past.policy,
    capturedAt: origin - minute,
    prices: past.policy.prices.map((p) => ({
      ...p,
      priceAsOf: origin - minute,
    })),
  };
  const series: Evidence = {
    now: end,
    policy,
    roster: {
      since: start + offset,
      intervals: [
        { team: "team", from: start + offset, to: null, enrolled: 4 },
      ],
    },
    counters: complete.counters.map((row) => ({
      ...row,
      bucket: row.bucket + offset,
    })),
    history: complete.history.map((row) => ({
      at: row.at + offset,
      routes: row.routes.map((r) => ({
        ...r,
        observedAt: r.observedAt + offset,
        windows: r.windows.map((w) => ({
          ...w,
          observedAt: w.observedAt + offset,
          resetAt: w.resetAt === null ? null : w.resetAt + offset,
        })),
      })),
    })),
  };
  const result = predictWeek(series, provider, origin, policy);
  assert.equal(result?.forecast.to, end);
  assert.equal(result?.compare(series)?.actualPersonWeeks, 4);
  assert.equal(result?.compare(series)?.actualPeakGap, 15);
});

test("an equal-time price is too late and aggregate request loads cannot prove overlap", () => {
  const boundaryPolicy = {
    ...snapshot,
    prices: past.policy.prices.map((row) => ({ ...row, priceAsOf: from })),
  };
  assert.equal(predictWeek(past, provider, from, boundaryPolicy), undefined);
  const requests = rewrite(past, (r) => ({
    ...r,
    windows: r.windows.map((w) => ({ ...w, unit: "requests" })),
  }));
  assert.equal(forecast(requests), undefined);
});

test("a later policy cannot borrow an older catalog timestamp", () => {
  const olderCatalog = {
    ...snapshot,
    prices: snapshot.prices.map((price) => ({
      ...price,
      priceAsOf: from - 2 * minute,
    })),
  };
  assert.deepEqual(
    predictWeek(past, provider, from, olderCatalog)?.forecast,
    locked.forecast
  );
  for (const capturedAt of [
    from - 2 * minute,
    from,
    from + minute,
    Number.NaN,
  ]) {
    const later = { ...past.policy, reserve: 0.5, capturedAt };
    assert.equal(predictWeek(past, provider, from, later), undefined);
  }
});

test("the held-out peak distinguishes a decimal tie from a strict shortage", () => {
  for (const reserve of [0.05, 0.05000000000000001]) {
    const prediction = predictWeek(past, provider, from, {
      ...snapshot,
      reserve,
    });
    assert.equal(
      prediction?.compare(actual)?.actualPeakGap,
      reserve === 0.05 ? 0 : 1e-15
    );
  }
});
