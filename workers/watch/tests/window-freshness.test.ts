import assert from "node:assert/strict";

import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { aggregateHistory } from "../src/history.ts";
import { buildPlan } from "../src/planning.ts";
import type { Reading, WindowReading } from "../src/readings.ts";
import { observedReplay } from "../src/replay.ts";
import { estimateBurn, forecast } from "../src/runway.ts";
import { from, minute, provider, sample, training } from "./planning-data.ts";

const balance = (at: number, change: Partial<WindowReading>): Reading => ({
  at,
  routes: sample(at, 0, 0).routes.map((r) => ({
    ...r,
    windows: r.windows.map((w, i) => (i === 0 ? { ...w, ...change } : w)),
  })),
});

const current = (reading: Reading, now: number) =>
  aggregateHistory({
    now,
    readings: [reading],
    enrollment: training.roster,
    operations: [],
    providers: [],
    periodCount: 1,
  }).providers[0];

test("a reset during capture or before a read invalidates even a blocked route", () => {
  for (const at of [from - 1, from]) {
    const row = balance(at, { observedAt: from - 1, resetAt: from });
    const blocked = {
      ...row,
      routes: row.routes.map((route) => ({ ...route, healthy: false })),
    };
    const status = forecast(provider, [blocked], from);
    assert.equal(status.exhaustionAt, null);
    assert.equal(status.state, "learning");
    assert.equal(forecast(provider, [row], from).healthy, 0);
    assert.equal(current(row, from)?.stale, true);
    assert.equal(current(row, from)?.healthy, 0);
  }
  const fresh = balance(from, { resetAt: from + 1 });
  assert.equal(forecast(provider, [fresh], from).healthy, 1);
  assert.equal(current(fresh, from)?.stale, false);
});

test("a previously idle hour cannot establish current burn after a refill", () => {
  const hour = Array.from({ length: 61 }, (_, i) =>
    sample(from + (i - 61) * minute, 0, 0)
  );
  assert.equal(estimateBurn(provider, hour, from - 1).learning, false);
  assert.deepEqual(estimateBurn(provider, hour, from).byUnit, {});
});

test("an idle replay still requires fresh balances in every frame", () => {
  const first = sample(from, 0, 0);
  const at = from + minute;
  const idle = (change: Partial<WindowReading>) =>
    observedReplay([first, balance(at, change)], provider, () => 4);
  assert.equal(idle({}), true);
  assert.equal(idle({ observedAt: at - 2 * minute }), false);
  assert.equal(idle({ observedAt: at + 1 }), false);
  const expired = balance(from, { observedAt: from - 1, resetAt: from });
  assert.equal(
    observedReplay([expired, sample(at, 0, 0)], provider, () => 4),
    false
  );
});

test("two models cannot disagree about ownership of a bucket", () => {
  const [route] = sample(from, 0, 0).routes;
  assert.ok(route);
  const other = {
    ...route,
    model: "other",
    windows: route.windows.map((w, i) => ({ ...w, shared: i === 0 })),
  };
  const row = { at: from, routes: [route, other] };
  assert.equal(current(row, from)?.stale, true);
});

test("a reset or a second claim on one account's quota cannot size a pool", () => {
  const [route] = sample(from, 0, 0).routes;
  assert.ok(route);
  const collision = {
    at: from,
    routes: [route, { ...route, account: "added" }],
  };
  for (const last of [
    balance(from, { observedAt: from - 1, resetAt: from }),
    collision,
  ]) {
    const history = [...training.history.slice(0, -1), last];
    const { projection, breaches } = buildPlan({ ...training, history }, []);
    const row = projection.stages[0]?.providers[0];
    assert.equal(row?.required, null);
    assert.equal(row?.demand, null);
    assert.equal(breaches.size, 0);
  }
});

test("ambiguous demand across fresh shared limits cannot hide a blocked provider", () => {
  const [route] = sample(from, 0, 0).routes;
  assert.ok(route);
  const shared = {
    ...route,
    windows: route.windows.map((w) => ({ ...w, shared: true })),
  };
  const row = { at: from, routes: [shared] };
  assert.equal(current(row, from)?.stale, true);
  assert.equal(current(row, from)?.healthy, 1);
  assert.equal(forecast(provider, [row], from).healthy, 1);
  for (const blocked of [
    { ...shared, healthy: false },
    { ...shared, streams: shared.maxStreams },
  ]) {
    const capacity = (at: number, now: number) => {
      const reading = {
        at,
        routes: [
          {
            ...blocked,
            windows: blocked.windows.map((w) => ({ ...w, resetAt: from + 1 })),
          },
        ],
      };
      const result = forecast(provider, [reading], now);
      return alerts({
        status: { asOf: at, providers: [result], incidents: [] },
        projection: { asOf: null, enrolled: null, stages: [] },
        breaches: new Set<string>(),
        failures: null,
        annualLimit: null,
        missing: false,
      }).some((s) => s.kind === "capacity" && s.severity === "critical");
    };
    assert.equal(capacity(from, from), true);
    assert.equal(capacity(from, from + 1), false);
    assert.equal(capacity(from + 1, from + 1), false);
  }
});
