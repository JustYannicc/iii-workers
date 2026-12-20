import assert from "node:assert/strict";

import { test } from "vitest";

import { jointRefill, meteredForecast } from "../src/joint-refill.ts";
import type { MeteredInventory } from "../src/metered-coverage.ts";
import type { Reading } from "../src/readings.ts";
import { forecast } from "../src/runway.ts";

const minute = 60_000;
const now = Date.UTC(2027, 0, 31, 23, 42);
const inventory = {
  provider: "example",
  model: "sample",
  aliases: ["a", "b"],
  complete: true,
  windows: [
    {
      bucket: "cash",
      shared: true,
      kind: "spend",
      unit: "micros",
      limit: 10_000,
      schedule: { cadence: "calendar_month", timeZone: "UTC" },
    },
    {
      bucket: "short",
      shared: true,
      kind: "rate",
      unit: "requests",
      limit: 200,
      schedule: {
        cadence: "fixed",
        periodMs: 120 * minute,
        anchor: now + 8 * minute,
      },
    },
    {
      bucket: "long",
      shared: true,
      kind: "rate",
      unit: "requests",
      limit: 2000,
      schedule: {
        cadence: "fixed",
        periodMs: 1440 * minute,
        anchor: now + 14 * minute,
      },
    },
  ],
} as const satisfies MeteredInventory;

const history = () =>
  Array.from({ length: 61 }, (_, i) => {
    const at = now - (60 - i) * minute;
    const common = { observedAt: at, shared: true, reserved: 0 };
    const rate = {
      ...common,
      kind: "rate",
      unit: "requests",
      cadence: "fixed",
    } as const;
    return {
      at,
      routes: ["a", "b"].map((account) => ({
        provider: "example",
        model: "sample",
        account,
        billing: "metered" as const,
        observedAt: at,
        connected: true,
        healthy: true,
        streams: 0,
        maxStreams: 4,
        windows: [
          {
            ...rate,
            bucket: "short",
            remaining: 63 - i,
            limit: 200,
            resetAt: now + 8 * minute,
            periodMs: 120 * minute,
          },
          {
            ...rate,
            bucket: "long",
            remaining: 1000 - i,
            limit: 2000,
            resetAt: now + 14 * minute,
            periodMs: 1440 * minute,
          },
          {
            ...common,
            bucket: "cash",
            kind: "spend" as const,
            unit: "micros",
            remaining: 500 - i,
            limit: 10_000,
            cadence: "calendar_month" as const,
            timeZone: "UTC",
            resetAt: now + 18 * minute,
            periodMs: 31 * 1440 * minute,
          },
        ],
      })),
    };
  });

const withheld = (
  rows: readonly Reading[],
  expected: MeteredInventory | null
) => {
  const result = forecast("example", rows, now, expected);
  assert.equal(result.state, "learning");
  assert.equal(result.healthy, 0);
  assert.equal(result.exhaustionAt, null);
  assert.equal(result.nextResetAt, null);
  assert.equal(result.deficit, null);
  assert.equal(result.unit, null);
};

test("checks independent limits by bucket even when both units remain", () => {
  const rows = history();
  const original = forecast("example", rows, now);
  assert.equal(original.exhaustionAt, now + 4 * minute);
  assert.deepEqual(forecast("example", rows, now, inventory), original);
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows.shift();
    }
  }
  assert.equal(forecast("example", rows, now).state, "healthy");
  withheld(rows, inventory);
});

test("requires complete, unique aliases and both kinds of shared window", () => {
  const rows = history();
  const [cash, short] = inventory.windows;
  withheld(rows, null);
  withheld(rows, { ...inventory, aliases: ["a", "a"] });
  withheld(rows, { ...inventory, windows: [cash] });
  withheld(rows, { ...inventory, windows: [...inventory.windows, short] });
  withheld(rows, { ...inventory, model: "different" });
  const middle = rows.at(30);
  assert.ok(middle);
  middle.routes.pop();
  withheld(rows, inventory);
});

test("rejects changed phase, calendar zone or cap even on every alias", () => {
  const [cash, short, long] = inventory.windows;
  const rows = history();
  for (const other of [
    { ...short, schedule: { ...short.schedule, anchor: now + 9 * minute } },
    { ...short, limit: 201 },
    { ...short, schedule: { ...short.schedule, periodMs: 121 * minute } },
  ]) {
    withheld(rows, { ...inventory, windows: [cash, other, long] });
  }
  withheld(rows, {
    ...inventory,
    windows: [
      { ...cash, schedule: { ...cash.schedule, timeZone: "Europe/Paris" } },
      short,
      long,
    ],
  });
});

test("a saturated route cannot bypass missing coverage in the checked forecast", () => {
  const rows = history();
  rows.splice(30, 1);
  for (const route of rows.at(-1)?.routes ?? []) {
    route.streams = route.maxStreams;
  }
  assert.equal(forecast("example", rows, now).exhaustionAt, now);
  withheld(rows, inventory);
});

test("conflicting balances at the hour cutoff withhold both input orders", () => {
  for (const position of [0, 1]) {
    const rows = history();
    const first = rows.at(0);
    assert.ok(first);
    const conflict = structuredClone(first);
    for (const route of conflict.routes) {
      for (const window of route.windows) {
        if (window.kind === "rate") {
          window.remaining += 60;
        }
      }
    }
    rows.splice(position, 0, conflict);
    withheld(rows, inventory);
  }
});

test("a fractional forecast clock cannot produce a fractional ETA", () => {
  const status = forecast("example", history(), now + 0.5, inventory);
  assert.equal(status.state, "learning");
  assert.equal(status.exhaustionAt, null);
});

test("a reported spend shortage cannot justify a refill with missing rate evidence", () => {
  const rows = history();
  for (const row of rows) {
    for (const route of row.routes) {
      route.windows = route.windows.filter((w) => w.bucket !== "short");
      for (const w of route.windows) {
        if (w.bucket === "cash") {
          w.remaining -= 437;
        }
      }
    }
  }
  assert.equal(jointRefill("example", rows, now)?.jointAt, now + 18 * minute);
  const result = meteredForecast("example", rows, now, inventory);
  assert.equal(result.status.state, "learning");
  assert.equal(result.status.exhaustionAt, null);
  assert.equal(result.refill, null);
});

test("an independent inventory is required even when the clocks match", () => {
  const rows = history();
  const { status, refill } = meteredForecast("example", rows, now, inventory);
  assert.equal(status.exhaustionAt, now + 4 * minute);
  assert.equal(refill?.firstMissAt, status.exhaustionAt);
  assert.equal(refill?.jointAt, now + 8 * minute);
  assert.equal(meteredForecast("example", rows, now, null).refill, null);
  assert.equal(
    meteredForecast("example", rows, now + 2 * minute, inventory).refill,
    null
  );
});
