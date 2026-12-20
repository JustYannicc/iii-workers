import assert from "node:assert/strict";

import { test } from "vitest";

import { jointRefill } from "../src/joint-refill.ts";
import type { Reading, WindowReading } from "../src/readings.ts";
import { forecast } from "../src/runway.ts";

const minute = 60_000;
const now = Date.UTC(2027, 0, 31, 23, 42);
const provider = "example";
const at = (n: number) => now + n * minute;

const history = (
  long = 20,
  cash = 160_000,
  reverse = false,
  extra?: Partial<WindowReading>
) =>
  Array.from({ length: 61 }, (_, i) => {
    const observedAt = at(i - 60);
    const rate = {
      kind: "rate",
      cadence: "fixed",
      unit: "requests",
      shared: true,
      observedAt,
      reserved: 5,
    } as const;
    const windows: WindowReading[] = [
      {
        ...rate,
        bucket: "short",
        remaining: 20 + 5 * (60 - i),
        limit: 720,
        resetAt: at(8),
        periodMs: 120 * minute,
      },
      {
        ...rate,
        bucket: "long",
        remaining: long + 5 * (60 - i),
        limit: 9000,
        resetAt: at(14),
        periodMs: 1440 * minute,
      },
      {
        bucket: "cash",
        kind: "spend",
        unit: "micros",
        shared: true,
        observedAt,
        reserved: 40_000,
        remaining: cash + 40_000 * (60 - i),
        limit: 150_000_000,
        cadence: "calendar_month",
        timeZone: "UTC",
        resetAt: at(18),
        periodMs: 31 * 1440 * minute,
      },
    ];
    if (extra) {
      windows.push({
        ...rate,
        bucket: "other",
        remaining: 3,
        reserved: 0,
        limit: 4,
        periodMs: 240 * minute,
        resetAt: at(7),
        ...extra,
      });
    }
    if (reverse) {
      windows.reverse();
    }
    return {
      at: observedAt,
      routes: ["a", "b"].map((account) => ({
        provider,
        account,
        model: "one",
        billing: "metered" as const,
        observedAt,
        connected: true,
        healthy: true,
        streams: 0,
        maxStreams: 2,
        windows: [...windows],
      })),
    };
  });
const inspect = (rows: readonly Reading[]) => jointRefill(provider, rows, now);

test("the first minute remains ordered but the conditional refill is independent of window order", () => {
  const forward = history();
  const backwards = history(20, 160_000, true);
  assert.equal(forecast(provider, forward, now).nextResetAt, at(8));
  assert.equal(forecast(provider, backwards, now).nextResetAt, at(18));
  const miss = inspect(forward);
  assert.deepEqual(inspect(backwards), miss);
  assert.equal(miss?.firstMissAt, at(4));
  assert.equal(miss?.feasibleShare, 0);
  assert.deepEqual(
    miss?.binding.map((row) => [row.bucket, row.unit, row.resetAt]),
    [
      ["cash", "micros", at(18)],
      ["long", "requests", at(14)],
      ["short", "requests", at(8)],
    ]
  );
  assert.equal(miss?.jointAt, at(18));
  assert.equal(miss?.fullMinuteAt, at(18));
});

test("even a nonbinding balance may need a refill, except at one full minute left", () => {
  const early = inspect(history(250, 199_999));
  assert.deepEqual(
    early?.binding.map((row) => row.bucket),
    ["short"]
  );
  assert.deepEqual(early?.required, [
    { bucket: "cash", resetAt: at(18) },
    { bucket: "short", resetAt: at(8) },
  ]);
  assert.equal(early?.jointAt, at(18));
  assert.equal(inspect(history(250, 200_000))?.jointAt, at(8));
});

test("a partial first charge consumes every balance before the pause", () => {
  const rows = history(250, 216_000);
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows = route.windows.map((w) =>
        w.bucket === "short" ? { ...w, remaining: w.remaining + 2 } : w
      );
    }
  }
  assert.equal(inspect(rows)?.feasibleShare, 0.4);
  assert.equal(inspect(rows)?.jointAt, at(8));
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows = route.windows.map((w) =>
        w.bucket === "cash" ? { ...w, remaining: w.remaining - 1 } : w
      );
    }
  }
  assert.equal(inspect(rows)?.jointAt, at(18));
});

test("a refill below one minute keeps the cause but withholds a time", () => {
  const result = inspect(history(250, 200_000, false, {}));
  assert.equal(result?.firstMissAt, at(1));
  assert.equal(result?.feasibleShare, 0.6);
  assert.deepEqual(
    result?.binding.map((row) => row.bucket),
    ["other"]
  );
  assert.equal(result?.jointAt, null);
  assert.equal(result?.fullMinuteAt, null);
});

test("a refill between ticks is first spendable at the following tick", () => {
  const result = inspect(
    history(250, 200_000, false, { limit: 5, resetAt: at(7) + 1 })
  );
  assert.equal(result?.jointAt, at(7) + 1);
  assert.equal(result?.fullMinuteAt, at(8));
});

test("a changed alias or mixed scope is outside the calculation", () => {
  const rows = history();
  assert.equal(inspect(rows.slice(1)), undefined);
  for (const row of rows) {
    const [, second] = row.routes;
    assert.ok(second);
    second.model = "other";
  }
  assert.equal(inspect(rows), undefined);
  const different = history();
  for (const row of different) {
    for (const route of row.routes) {
      route.windows = route.windows.map((w) => ({ ...w, shared: false }));
    }
  }
  assert.equal(inspect(different), undefined);
});

test("two fifths of a minute fit all three, independent of alias and window order", () => {
  const rows = history(22, 176_000);
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows = route.windows.map((w) =>
        w.bucket === "short" ? { ...w, remaining: w.remaining + 2 } : w
      );
      if (route.account === "a") {
        route.windows.reverse();
      }
    }
  }
  const result = inspect(rows);
  assert.equal(result?.feasibleShare, 0.4);
  assert.deepEqual(
    result?.binding.map((row) => row.bucket),
    ["cash", "long", "short"]
  );
  assert.equal(result?.fullMinuteAt, at(18));
  for (const row of rows) {
    row.routes.reverse();
  }
  assert.deepEqual(inspect(rows), result);
});

test("zero measured demand for a reported unit withholds the analysis", () => {
  const rows = history();
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows = route.windows.map((w) =>
        w.kind === "spend" ? { ...w, remaining: 160_000 } : w
      );
    }
  }
  assert.equal(inspect(rows), undefined);
});
