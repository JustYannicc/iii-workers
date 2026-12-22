import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { ForecastReason } from "health-contract/forecast-view";
import { GaugeView } from "health-contract/gauges";
import { test } from "vitest";

import { published } from "../src/capacity-forecast.ts";
import type { LayoutCache } from "../src/capture-layout.ts";
import { limit, refusal, session, week } from "../src/claude-inventory.ts";
import { closingDebit } from "../src/claude-usage.ts";
import { gaugeView } from "../src/gauge-projection.ts";
import type { Evidence } from "../src/planning.ts";
import { prepareCapacity } from "../src/prepare-capacity.ts";
import { projectCapacity } from "../src/projection.ts";
import { minute, minutes, route, sample, start } from "./claude-data.ts";

const now = start + 4 * week;
const models = ["claude-fable-5-2", "claude-sonnet-4-6"];
// A hidden weekly debit in minute 10,080 is gone before sampling.
// The uninterrupted five-hour counter still sees its own 320 points.
const historyFor = (disabled?: string) => {
  const cache: LayoutCache = new Map();
  return Array.from({ length: (4 * week) / minute + 1 }, (_, i) => {
    const at = start + i * minute;
    const elapsed = i % (week / minute);
    const spent = Math.floor(elapsed / 2);
    const weeklyReset = week / minute;
    const inContinuingSession =
      i >= weeklyReset && i < Math.ceil(weeklyReset / 300) * 300;
    const amounts = [
      8 * (i % 300) + (inContinuingSession ? 320 : 0),
      spent,
      spent,
      Math.floor(elapsed / 4),
      Math.floor(elapsed / 3),
      0,
      Math.floor(elapsed * 0.75),
    ];
    return sample(
      at,
      models.map((m) => ({
        ...route(at, amounts, "a", m),
        healthy: m !== disabled,
      })),
      cache
    );
  });
};

const source: Evidence = {
  now,
  history: historyFor(),
  roster: {
    since: start,
    intervals: [{ team: "team", from: start, to: null, enrolled: 1 }],
  },
  policy: {
    zone: "UTC",
    weekStartsOn: 1,
    annualLimit: null,
    failureRate: 0.05,
    otherMonthlyUsd: 0,
    reserve: 0.2,
    prices: [
      {
        provider: "claude",
        priceAsOf: now,
        monthlyUsdPerAccount: 25,
        fixedMonthlyUsd: 0,
        equivalentAccount: "a",
      },
    ],
  },
  counters: Array.from({ length: (4 * week) / (15 * minute) }, (_, i) => ({
    bucket: start + i * 15 * minute,
    provider: "",
    requests: 0,
    failures: 0,
    blocked: 0,
    throttles: 0,
  })),
};

test("four weeks with seven counters including Fable size one account and debit the common week once", () => {
  const prepared = prepareCapacity(source, [1], false);
  const [provider] = prepared.request.providers;
  assert.ok(provider);
  assert.deepEqual(provider.weeklyLimits, [limit]);
  for (const period of provider.periods) {
    assert.equal(period.burn, 5040);
    assert.equal(Math.max(...period.peaks.map((p) => p.demand)), 7560);
  }
  const { stages } = projectCapacity(prepared.request, prepared.verify);
  assert.deepEqual(
    stages.map((s) => s.providers[0]?.required),
    [1, 2]
  );
  assert.equal(stages[0]?.providers[0]?.quality, "ready");
  const view = gaugeView(prepareCapacity(source, [], true));
  assert.ok(Schema.is(GaugeView)(view));
  const [row] = view.providers;
  assert.ok(row?.state === "ready");
  assert.equal(row.sparePercent, 24);
  assert.equal(row.window, "fable");
  const tight = projectCapacity(
    { ...prepared.request, reserve: 0.3 },
    prepared.verify
  );
  const shortage = tight.stages[0]?.providers[0];
  assert.equal(shortage?.required, 2);
  assert.equal(shortage.weeklyGap, 0);
  assert.equal(shortage.peakGap, 560);
  assert.equal(shortage.limitingWeek, "fable");
  const shown = Effect.runSync(published(tight)).stages[0]?.providers[0];
  assert.equal(shown?.limitingWeek, "fable");
  assert.equal(shown.peakGap, null);
  assert.equal(shown.weeklyGap, null);
  assert.equal(shown.bindingAt, null);
  assert.equal(stages[1]?.providers[0]?.limitingWeek, undefined);
  assert.equal(row.additional, 0);
  assert.ok(!("accounts" in row));
});

test("an unknown account counts once across both model routes and withholds capacity", () => {
  const unknown = models.map((m) => ({
    ...route(now, [], "b", m),
    healthy: false,
    unavailable: true as const,
  }));
  const latest = sample(now, [
    ...models.map((m) => route(now, [0, 0, 0, 0, 0, 0], "a", m)),
    ...unknown,
  ]);
  const view = gaugeView(
    prepareCapacity({ ...source, history: [latest] }, [], true)
  );
  assert.deepEqual(view.providers, [
    {
      provider: "claude",
      state: "unavailable",
      observedAt: now,
      accounts: { measured: 1, unknown: 1 },
    },
  ]);
});

test("four weeks of paired readings keep an idle day and first use measurable after its clock appears", () => {
  const firstUse = start + 24 * 60 * minute;
  const clockAppears = firstUse + 60 * minute;
  const cache: LayoutCache = new Map();
  const history = Array.from({ length: (4 * week) / minute + 1 }, (_, i) => {
    const at = start + i * minute;
    const used = at < firstUse ? 0 : 1;
    const routes = models.map((model) => {
      const row = route(
        at,
        Array.from({ length: 7 }, () => used),
        "a",
        model
      );
      return {
        ...row,
        windows: row.windows.map((window) => {
          const period =
            window.periodMs ??
            (window.claudeWindow === "five_hour" ? session : week);
          return {
            ...window,
            resetAt:
              at < clockAppears
                ? null
                : firstUse +
                  (Math.floor((at - firstUse) / period) + 1) * period,
          };
        }),
      };
    });
    return sample(at, routes, cache);
  });
  const prepared = prepareCapacity({ ...source, history }, [1], false);
  const claude = prepared.request.providers.find(
    (provider) => provider.provider === "claude"
  );
  assert.ok(claude);
  assert.equal(claude.unknownLimit, false);
  assert.equal(claude.unavailableReason, undefined);
  const [stage] = projectCapacity(prepared.request, prepared.verify).stages;
  assert.ok(stage);
  const provider = stage.providers.find((row) => row.provider === "claude");
  assert.equal(provider?.quality, "ready");
});

test("a conflicting historical counter explains the refusal without exposing a label", () => {
  const at = start + minute;
  const bad = route(at, [0, 0, 0, 0, 0, 0]);
  const [w] = bad.windows;
  assert.ok(w);
  const history = source.history.with(
    1,
    sample(at, [{ ...bad, windows: [...bad.windows, w] }])
  );
  const prepared = prepareCapacity({ ...source, history }, [], false);
  const [stage] = projectCapacity(prepared.request, prepared.verify).stages;
  const [row] = gaugeView(prepared).providers;
  assert.ok(row?.state === "unavailable");
  assert.equal(row.reason, refusal.duplicate.reason);
  assert.equal(stage?.providers[0]?.reason, row.reason);
  for (const entry of Object.values(refusal)) {
    assert.ok(Schema.is(ForecastReason)(entry.reason));
  }
});

test("twelve steady weeks round the closing estimate upwards by at most one point", () => {
  for (let number = 1; number <= 12; number += 1) {
    const trueBurn = number * 701;
    const observed = Math.ceil((trueBurn * (week - minute)) / week);
    const estimate = closingDebit(observed, week, minute);
    assert.ok(estimate !== undefined);
    const measured = observed + estimate;
    assert.ok(measured >= trueBurn && measured <= trueBurn + 1);
  }
});

test("an extra burst confined to the last minute before a weekly reset is invisible", () => {
  const prepared = prepareCapacity(source, [], false);
  const [first, second] = prepared.request.providers[0]?.periods ?? [];
  const estimated = first?.burn;
  const opening = start + Math.floor(week / session) * session;
  const before = first?.peaks.find((p) => p.at === opening)?.demand;
  const after = second?.peaks.find((p) => p.at === opening)?.demand;
  assert.ok(before !== undefined && after !== undefined);
  // The later session reset estimates its own final minute from the
  // 299 observed minutes, including the continuing 320-point debit.
  const closing = Math.ceil((299 * 8 + 320) / 299);
  assert.equal(before + after - closing, 299 * 8 + 320);
  assert.equal(before + after, 2722);
  assert.ok(estimated !== undefined);
  // The series is sampled at minute openings. A burst after the final
  // observation is erased by the refill before the next one.
  let actual = 0;
  for (let i = 1; i <= week / minute; i += 1) {
    actual += i % 2 === 0 ? 1 : 0;
    if (i === week / minute) {
      actual += 1000;
    }
  }
  assert.equal(actual, 6040);
  assert.equal(estimated, 5040);
  assert.equal(actual - estimated, 1000);
});

test("the weekly counter retains a burst erased from the session at its reset", () => {
  const result = minutes(301, (at, i) => [
    route(at, [(i % 300) * 8, Math.floor(i / 2) + (i === 300 ? 120 : 0)]),
  ]);
  assert.ok(!("reason" in result));
  const [period] = result.weeks;
  assert.ok(period);
  const sessionEstimate = period.peaks.find(
    (p) => p.cycleEnd === start + session
  )?.demand;
  assert.equal(sessionEstimate, 2400);
  assert.equal(3400 - sessionEstimate, 1000);
  assert.equal(period.burn, 150 + 120);
});

test("a withheld two-counter plan cannot report a zero baseline for unknown demand", () => {
  const history = [...source.history];
  for (let i = 1; i <= 4; i += 1) {
    const index = (i * week) / minute - 1;
    const at = start + index * minute;
    history[index] = sample(
      at,
      models.map((m) => route(at, [0, 0], "a", m))
    );
  }
  history[history.length - 1] = sample(
    now,
    models.map((m) => route(now, [0, 0], "a", m))
  );
  const plan = prepareCapacity({ ...source, history }, [], false);
  const row = projectCapacity(plan.request, plan.verify).stages[0]
    ?.providers[0];
  assert.equal(row?.reason, refusal.terms.reason);
  assert.equal(row.baseline, null);
  assert.equal(row.demand, null);
  assert.equal(row.peakGap, null);
  assert.equal(row.weeklyGap, null);
});

test.each(models)(
  "the usable peer of an unhealthy %s route sizes one set of counters",
  (disabled) => {
    const evidence = { ...source, history: historyFor(disabled) };
    const plan = prepareCapacity(evidence, [], false);
    const [provider] = plan.request.providers;
    assert.ok(provider);
    assert.equal(provider.paid, 1);
    assert.equal(provider.healthy, 1);
    assert.deepEqual(provider.weeklyLimits, [limit]);
    const active = models.filter((m) => m !== disabled);
    assert.deepEqual(provider.healthyModels, [new Set(active)]);
    for (const period of provider.periods) {
      assert.equal(period.burn, 5040);
      assert.equal(Math.max(...period.peaks.map((p) => p.demand)), 7560);
      assert.ok(
        period.peaks.every(
          (p) => p.models?.length === 1 && p.models[0] === active[0]
        )
      );
    }
    const row = projectCapacity(plan.request, plan.verify).stages[0]
      ?.providers[0];
    assert.equal(row?.quality, "ready");
    assert.equal(row.required, 1);
    const [gauge] = gaugeView(prepareCapacity(evidence, [], true)).providers;
    assert.ok(gauge?.state === "ready");
    assert.equal(gauge.sparePercent, 24);
    // Ordinary selection still checks this counter when only Sonnet is healthy.
    assert.equal(gauge.window, "fable");
  }
);

test("only complete weeks following enrollment recovery can size capacity", () => {
  for (const delay of [0, 1]) {
    const since = now - 2 * week + delay;
    const evidence = {
      ...source,
      roster: {
        since,
        intervals: [{ team: "team", from: since, to: null, enrolled: 1 }],
      },
    };
    const { request, verify } = prepareCapacity(evidence, [], false);
    const forecast = projectCapacity(request, verify).stages[0]?.providers[0];
    const [gauge] = gaugeView(prepareCapacity(evidence, [], true)).providers;
    assert.equal(forecast?.required, delay === 0 ? 1 : null);
    assert.equal(gauge?.state, delay === 0 ? "limited" : "learning");
  }
});

test("a verified Claude family raises the rounded floor without exceeding exact placement", () => {
  const roster = {
    since: start,
    intervals: [{ team: "team", from: start, to: null, enrolled: 3 }],
  };
  const { request, verify } = prepareCapacity(
    { ...source, roster },
    [5, 9],
    false,
    true
  );
  const lower = projectCapacity(request, verify, "only");
  // Per person the common week rounds to 0.1 and Fable to 0.2.
  assert.deepEqual(
    lower.stages.map((stage) => stage.providers[0]?.minimumAccounts),
    [undefined, 2, 5]
  );
  const exact = projectCapacity(request, verify);
  for (const [index, stage] of exact.stages.entries()) {
    const required = stage.providers[0]?.required;
    const floor = lower.stages[index]?.providers[0]?.minimumAccounts;
    assert.ok(required !== undefined && required !== null);
    assert.ok(floor === undefined || floor <= required);
  }
});
