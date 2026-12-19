import assert from "node:assert/strict";

import { test } from "vitest";

import type { Reading, WindowReading } from "../src/readings.ts";
import { estimateBurn, forecast } from "../src/runway.ts";

const provider = "example";
const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;
const reset = Date.UTC(2026, 2, 1);

const reading = (
  at: number,
  shared: boolean,
  overrides: Partial<WindowReading> = {}
): Reading => {
  const before = at < reset;
  const balance: WindowReading = {
    bucket: "balance",
    kind: shared ? "spend" : "quota",
    shared,
    unit: shared ? "micros" : "tokens",
    limit: 100,
    remaining: before ? 40 : 75,
    reserved: 0,
    cadence: "fixed",
    periodMs: week,
    resetAt: before ? reset : reset + week,
    observedAt: at,
    ...overrides,
  };
  return {
    at,
    routes: (shared ? ["first", "second"] : ["first"]).map((account) => ({
      provider,
      account,
      model: "model",
      billing: shared ? "metered" : "quota",
      connected: true,
      healthy: true,
      streams: 0,
      maxStreams: 2,
      observedAt: at,
      windows: [balance],
    })),
  };
};

const through = (end: number, shared = false) =>
  Array.from({ length: 61 }, (_, i) =>
    reading(end - (60 - i) * minute, shared)
  );

for (const shared of [false, true]) {
  const name = shared ? "shared project spend" : "subscription quota";
  const unit = shared ? "micros" : "tokens";

  test(`${name} counts the opening debit once without adding coverage`, () => {
    const before = through(reset - 1, shared);
    assert.equal(
      estimateBurn(provider, before, reset - 1).byUnit[unit]?.perMinute,
      0
    );
    for (const delay of [0, 1]) {
      const end = reset + delay;
      const history = through(end, shared);
      const burn = estimateBurn(provider, history, end);
      assert.equal(burn.learning, false);
      const rates = burn.byUnit[unit];
      assert.equal(rates?.last15Minutes, (25 * minute) / (14 * minute + delay));
      assert.equal(rates?.lastHour, (25 * minute) / (59 * minute + delay));
      const result = forecast(provider, history, end);
      assert.equal(result.state, "low");
      assert.equal(result.exhaustionAt, end + 43 * minute);
    }
  });

  test(`${name} expires the debit at each left boundary`, () => {
    const history = through(reset, shared);
    for (let i = 1; i <= 60; i += 1) {
      const end = reset + i * minute;
      if (i === 15 || i === 60) {
        for (const offset of [-1, 0, 1]) {
          const at = end + offset;
          const rows = [...history, reading(at, shared)];
          const burn = estimateBurn(provider, rows, at);
          assert.equal(burn.learning, false);
          const rates = burn.byUnit[unit];
          assert.equal(
            rates?.last15Minutes,
            i === 15 && offset < 0 ? (25 * minute) / (15 * minute - 1) : 0
          );
          const duration = Math.max(59 * minute, at - reset);
          assert.equal(
            rates?.lastHour,
            i === 60 && offset >= 0 ? 0 : (25 * minute) / duration
          );
        }
      }
      history.push(reading(end, shared));
    }
  });
}

test("a full refill is idle and only a later decrease adds to an opening debit", () => {
  const prior = through(reset).slice(0, -1);
  const full = [...prior, reading(reset, false, { remaining: 100 })];
  const idle = estimateBurn(provider, full, reset);
  assert.equal(idle.learning, false);
  assert.equal(idle.byUnit.tokens?.perMinute, 0);
  const end = reset + minute;
  const rows = [
    ...prior,
    reading(reset, false),
    reading(reset + 1, false),
    reading(end, false, { remaining: 70 }),
  ];
  const rates = estimateBurn(provider, rows, end).byUnit.tokens;
  assert.equal(rates?.last15Minutes, 30 / 14);
  assert.equal(rates?.lastHour, 30 / 59);
});

test("a point cannot fill missing coverage or supply an elapsed interval", () => {
  const history = through(reset);
  const pair = history.slice(-2);
  assert.deepEqual(estimateBurn(provider, pair, reset).byUnit, {});
  for (const rows of [
    pair,
    history.slice(1),
    [
      ...history.slice(0, -2),
      reading(reset - minute - 1, false),
      reading(reset, false),
    ],
  ]) {
    assert.equal(estimateBurn(provider, rows, reset).learning, true);
    assert.equal(forecast(provider, rows, reset).state, "learning");
  }
});

test("stale observations and unverified resets withhold the rate", () => {
  const prior = through(reset).slice(0, -1);
  for (const change of [
    { observedAt: reset - 1 },
    { observedAt: reset - 2 * minute },
    { resetAt: reset + week + 1 },
    { cadence: undefined },
    { periodMs: null },
    { periodMs: day },
    { limit: 200 },
  ]) {
    const rows = [...prior, reading(reset, false, change)];
    const burn = estimateBurn(provider, rows, reset);
    assert.equal(burn.learning, true);
    assert.deepEqual(burn.byUnit, {});
    assert.equal(forecast(provider, rows, reset).exhaustionAt, null);
  }
});

test("a calendar refill can start a longer month", () => {
  const history = Array.from({ length: 61 }, (_, i) => {
    const at = reset - (60 - i) * minute;
    return reading(at, true, {
      cadence: "calendar_month",
      timeZone: "UTC",
      periodMs: (at < reset ? 28 : 31) * day,
      resetAt: at < reset ? reset : reset + 31 * day,
    });
  });
  const burn = estimateBurn(provider, history, reset);
  assert.equal(burn.learning, false);
  assert.equal(burn.byUnit.micros?.last15Minutes, 25 / 14);
});

test("duplicate timestamps and changes to a fixed period cannot establish a rate", () => {
  const history = through(reset);
  for (const last of [
    reading(reset, false),
    reading(reset + minute, false, { periodMs: day }),
  ]) {
    const rows = [...history, last];
    const burn = estimateBurn(provider, rows, last.at);
    assert.equal(burn.learning, true);
    assert.deepEqual(burn.byUnit, {});
    assert.equal(forecast(provider, rows, last.at).state, "learning");
  }
});
