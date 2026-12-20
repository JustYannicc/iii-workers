import assert from "node:assert/strict";

import { test } from "vitest";

import { checkRunway } from "../src/check-runway.ts";
import { jointRefill, meteredForecast } from "../src/joint-refill.ts";
import type { MeteredInventory } from "../src/metered-coverage.ts";
import { forecast } from "../src/runway.ts";
import { meteredExample } from "./metered-example.ts";

const minute = 60_000;
const cost = 2_000_000_000;
const { readings, schema } = meteredExample();
const { provider, now } = readings;
const at = (n: number) => now + n * minute;

const scenario = (
  difference: number,
  cap = 150_000_000_000,
  aliases = ["a"],
  reverse = false,
  period = 1440,
  held = 0
) => {
  const rate = {
    bucket: "short",
    kind: "rate",
    unit: "requests",
    shared: true,
    limit: 720,
    periodMs: 120 * minute,
  } as const;
  const spend = {
    bucket: "cash",
    kind: "spend",
    unit: "micros",
    shared: true,
    limit: cap,
    periodMs: period * minute,
  } as const;
  const expected: MeteredInventory = {
    provider,
    model: "sample",
    aliases,
    complete: true,
    windows: [rate, spend].map(({ periodMs, ...w }) => ({
      ...w,
      schedule: { cadence: "fixed", anchor: at(2), periodMs },
    })),
  };
  const history = readings.history.map((row, i) => {
    const common = {
      observedAt: row.at,
      reserved: 0,
      resetAt: at(2),
      cadence: "fixed",
    } as const;
    const windows = [
      { ...rate, ...common, remaining: 5 * (61 - i) },
      {
        ...spend,
        ...common,
        remaining: cost * (61 - i) + difference,
        reserved: i === 60 ? held : 0,
      },
    ];
    return {
      at: row.at,
      routes: aliases.map((account) => ({
        provider,
        account,
        model: "sample",
        billing: "metered" as const,
        observedAt: row.at,
        connected: true,
        healthy: true,
        streams: 0,
        maxStreams: 1,
        windows: reverse === (account === "a") ? windows.toReversed() : windows,
      })),
    };
  });
  return { schema, expected, readings: { history, provider, now } };
};

const check = (sample: ReturnType<typeof scenario>) =>
  checkRunway(Buffer.from(JSON.stringify(sample)));

test("one missing micro-unit precedes the later visible shortage", () => {
  for (const aliases of [["a"], ["a", "b"], ["b", "a"]]) {
    for (const reverse of [true, false]) {
      const input = scenario(-1, undefined, aliases, reverse);
      const {
        expected,
        readings: { history },
      } = input;
      const status = forecast(provider, history, now, expected);
      assert.deepEqual(forecast(provider, history, now), status);
      assert.equal(status.state, "exhausted");
      assert.equal(status.exhaustionAt, at(1));
      assert.equal(status.deficit, 1);
      assert.equal(status.unit, "micros");
      const result = meteredForecast(provider, history, now, expected);
      assert.deepEqual(result.status, status);
      assert.deepEqual(result.refill, jointRefill(provider, history, now));
      assert.equal(result.refill?.firstMissAt, at(1));
      assert.equal(result.refill?.fullMinuteAt, at(2));
      assert.deepEqual(check(input), {
        firstMissAfterMinutes: 1,
        oneLimitResetAfterMinutes: 2,
        fullMinuteAfterPauseMinutes: 2,
        bindingLimits: 1,
        requiredRefills: 2,
      });
    }
  }
});

test("a reset cannot hide a shortfall even when the next 48 hours fit", () => {
  for (const diff of [-3, -2, -1, 0, 1]) {
    const input = scenario(diff, 1440 * cost);
    const {
      expected,
      readings: { history },
    } = input;
    const legacy = forecast(provider, history, now);
    const { status, refill } = meteredForecast(
      provider,
      history,
      now,
      expected
    );
    assert.deepEqual(status, forecast(provider, history, now, expected));
    assert.deepEqual(legacy, status);
    assert.equal(status.state, diff < 0 ? "exhausted" : "healthy");
    assert.equal(status.deficit, diff < 0 ? -diff : null);
    assert.equal(status.exhaustionAt, diff < 0 ? at(1) : null);
    assert.equal(refill?.firstMissAt ?? null, status.exhaustionAt);
    assert.equal(
      check(input)?.firstMissAfterMinutes ?? null,
      diff < 0 ? 1 : null
    );
  }
});

test("exact capacity and a surplus both leave the later shortage visible", () => {
  for (const difference of [0, 1]) {
    const input = scenario(difference);
    assert.equal(
      forecast(provider, input.readings.history, now).exhaustionAt,
      at(77)
    );
    assert.equal(check(input)?.firstMissAfterMinutes, 77);
  }
});

test("a single missing unit after a reset is still a miss", () => {
  const input = scenario(0, 1440 * cost - 1);
  const {
    expected,
    readings: { history },
  } = input;
  const { status, refill } = meteredForecast(provider, history, now, expected);
  assert.deepEqual(forecast(provider, history, now), status);
  assert.equal(status.exhaustionAt, at(1441));
  assert.equal(status.deficit, 1);
  assert.equal(refill?.firstMissAt, at(1441));
  assert.equal(check(input)?.fullMinuteAfterPauseMinutes, 1442);
});

test("one sixtieth of a unit still counts as a deficit", () => {
  const input = scenario(0);
  const {
    expected,
    readings: { history },
  } = input;
  const first = history
    .at(0)
    ?.routes.at(0)
    ?.windows.find((w) => w.kind === "spend");
  assert.ok(first);
  first.remaining += 1;
  const { status, refill } = meteredForecast(provider, history, now, expected);
  assert.deepEqual(forecast(provider, history, now), status);
  assert.equal(status.deficit, 1 / 60);
  assert.equal(refill?.firstMissAt, at(1));
  assert.equal(check(input)?.firstMissAfterMinutes, 1);
});

test("withhold a rate that cannot be expressed in sixtieths after a reset", () => {
  const input = scenario(-1);
  const {
    expected,
    readings: { history },
  } = input;
  const reset = at(-59);
  const windows = expected.windows.map((w) =>
    w.kind === "spend"
      ? {
          ...w,
          schedule: {
            cadence: "fixed" as const,
            anchor: reset,
            periodMs: 1440 * minute,
          },
        }
      : w
  );
  input.expected = { ...expected, windows };
  for (const row of history) {
    for (const route of row.routes) {
      for (const w of route.windows) {
        if (w.kind === "spend") {
          w.resetAt = row.at < reset ? reset : reset + w.periodMs;
        }
      }
    }
  }
  assert.equal(forecast(provider, history, now).state, "exhausted");
  const { status, refill } = meteredForecast(
    provider,
    history,
    now,
    input.expected
  );
  assert.equal(status.state, "learning");
  assert.equal(status.healthy, 0);
  assert.equal(status.exhaustionAt, null);
  assert.equal(status.nextResetAt, null);
  assert.equal(status.deficit, null);
  assert.equal(status.unit, null);
  assert.equal(refill, null);
  assert.equal(jointRefill(provider, history, now), undefined);
  assert.equal(check(input), null);
});

test("the final minute of the horizon also requires a full budget", () => {
  for (const difference of [-1, 0]) {
    const input = scenario(0, 2879 * cost + difference, ["a", "b"], true, 2880);
    const {
      expected,
      readings: { history },
    } = input;
    const { status, refill } = meteredForecast(
      provider,
      history,
      now,
      expected
    );
    assert.deepEqual(forecast(provider, history, now), status);
    assert.equal(status.exhaustionAt, difference < 0 ? at(2880) : null);
    assert.equal(status.state, difference < 0 ? "low" : "healthy");
    assert.equal(refill?.firstMissAt ?? null, status.exhaustionAt);
    assert.equal(
      check(input)?.firstMissAfterMinutes ?? null,
      difference < 0 ? 2880 : null
    );
  }
});

test("a lower fractional rate cannot mask an exact peak in the same unit", () => {
  const input = meteredExample();
  const {
    expected,
    readings: { history },
  } = input;
  const anchor = at(-59);
  const periodMs = 1440 * minute;
  const windows = expected.windows.map((w) =>
    w.bucket === "long"
      ? { ...w, schedule: { cadence: "fixed" as const, anchor, periodMs } }
      : w
  );
  for (const [i, row] of history.entries()) {
    for (const route of row.routes) {
      for (const w of route.windows) {
        if (w.bucket === "long") {
          w.resetAt = i === 0 ? anchor : anchor + periodMs;
          w.remaining = w.limit - i;
        }
      }
    }
  }
  // The long window uses 60 requests across 59 minutes. The short one uses 5 per minute.
  const { status, refill } = meteredForecast(provider, history, now, {
    ...expected,
    windows,
  });
  assert.equal(status.exhaustionAt, at(4));
  assert.equal(refill?.firstMissAt, at(4));
});

test("an in-flight hold can be the last micro-unit on shared fixed windows", () => {
  const {
    readings: { history },
  } = scenario(0, undefined, ["a", "b"], false, 1440, 1);
  const status = forecast(provider, history, now);
  assert.equal(status.state, "exhausted");
  assert.equal(status.unit, "micros");
  assert.equal(status.deficit, 1);
  assert.equal(status.exhaustionAt, at(1));
  assert.equal(status.nextResetAt, at(2));
});
