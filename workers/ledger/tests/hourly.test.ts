import assert from "node:assert/strict";

import { test } from "vitest";

import { empty } from "../src/aggregate.ts";
import type { Summary } from "../src/aggregate.ts";
import { quarter } from "../src/contracts.ts";
import { hourlyUsage } from "../src/hourly.ts";

const hour = 4 * quarter;
const zone = "Europe/Berlin";
const end = Date.UTC(2026, 0, 15, 23);
const start = end - 48 * hour;
const row = (bucket: number, summary?: Partial<Summary>) => ({
  bucket,
  certificate: { bucket, poolSafe: false, teams: [] },
  cells: summary
    ? [
        {
          team: "example",
          provider: "one",
          model: "small",
          summary: { ...empty(), ...summary },
        },
      ]
    : [],
});
const idle = Array.from({ length: 192 }, (_, i) => row(start + i * quarter));
const read = (rows: typeof idle) => hourlyUsage(end + 9 * hour, zone, rows);

test("only the two complete local days enter the half-open hours", () => {
  const rows = [
    row(start - quarter, { output: 1 }),
    ...idle
      .with(0, row(start, { output: 2 }))
      .with(95, row(start + 95 * quarter, { output: 4 }))
      .with(96, row(start + 96 * quarter, { output: 8 }))
      .with(191, row(end - quarter, { output: 16 })),
    row(end, { output: 32 }),
  ].toReversed();
  const before = structuredClone(rows);
  const result = read(rows);
  assert.deepEqual(rows, before);
  assert.equal(result.unequalExposure, false);
  assert.deepEqual(result.unmatchedHours, []);
  assert.equal(result.hours.length, 48);
  const outputs = new Map([
    [0, 2],
    [23, 4],
    [24, 8],
    [47, 16],
  ]);
  for (const [i, entry] of result.hours.entries()) {
    assert.equal(entry.from, start + i * hour);
    assert.equal(entry.to, entry.from + hour);
    assert.equal(entry.usage?.output, outputs.get(i) ?? 0);
  }
  assert.deepEqual(result, hourlyUsage(end, zone, rows));
});

test("four empty seals are idle, while absent, duplicate and inconsistent quarters are unknown", () => {
  const zero = read(idle).hours[0]?.usage;
  assert.ok(zero);
  assert.equal(zero.attempts, 0);
  assert.equal(zero.freshInput, 0);
  assert.equal(zero.estimatedUsd, 0);
  assert.equal(zero.cacheShare, null);
  for (const i of [0, 1, 2, 3, 95, 96, 191]) {
    const bucket = start + i * quarter;
    for (const rows of [
      idle.toSpliced(i, 1),
      [...idle, row(bucket, { output: 1 })],
      idle.with(i, row(bucket + 1)),
      idle.with(i, { ...row(bucket + quarter), bucket }),
    ]) {
      const missing = read(rows).hours.filter((h) => h.usage === null);
      assert.equal(missing.length, 1);
      assert.equal(missing[0]?.from, start + Math.floor(i / 4) * hour);
    }
  }
});

test("pinned mixed and ordinary prices remain separate from measured retry charges", () => {
  const rows = idle
    .with(
      0,
      row(start, {
        attempts: 2,
        requests: 1,
        throttles: 1,
        input: 12,
        cacheRead: 2,
        cacheWrite: 3,
        output: 4,
        actualUsd: 0.125,
        estimatedUsd: 0.25,
        allFreshUsd: 0.125,
        cacheSavingsUsd: -0.125,
      })
    )
    .with(
      3,
      row(start + 3 * quarter, {
        attempts: 1,
        requests: 1,
        failures: 1,
        input: 8,
        cacheRead: 1,
        cacheWrite: 2,
        output: 2,
        stalePrices: true,
        actualUsd: 0.5,
        estimatedUsd: 1,
        allFreshUsd: 1,
        cacheSavingsUsd: 0,
      })
    );
  const value = read(rows).hours[0]?.usage;
  assert.ok(value);
  assert.deepEqual(
    [value.attempts, value.requests, value.failures, value.throttles],
    [3, 2, 1, 1]
  );
  assert.deepEqual(
    [
      value.input,
      value.freshInput,
      value.cacheRead,
      value.cacheWrite,
      value.output,
    ],
    [20, 12, 3, 5, 6]
  );
  assert.equal(value.cacheShare, 3 / 20);
  assert.equal(value.errorRate, 0.5);
  assert.equal(value.stalePrices, true);
  assert.equal(value.actualUsd, 0.625);
  assert.equal(value.estimatedUsd, 1.25);
  assert.equal(value.allFreshUsd, 1.125);
  assert.equal(value.cacheSavingsUsd, -0.125);
  const unknown = read(
    rows.with(
      2,
      row(start + 2 * quarter, {
        attempts: 1,
        estimatedUsd: null,
        allFreshUsd: null,
        cacheSavingsUsd: null,
      })
    )
  ).hours[0]?.usage;
  assert.ok(unknown);
  assert.equal(unknown.freshInput, 12);
  assert.equal(unknown.stalePrices, true);
  assert.equal(unknown.estimatedUsd, null);
  assert.equal(unknown.allFreshUsd, null);
  assert.equal(unknown.cacheSavingsUsd, null);
  assert.equal(unknown.actualUsd, 0.625);
});

test.each(["input", "cacheRead", "cacheWrite"] as const)(
  "unknown %s prevents a fresh input count without losing output",
  (field) => {
    const rows = idle.with(0, row(start, { [field]: null, output: 10 }));
    const value = read(rows).hours[0]?.usage;
    assert.equal(value?.freshInput, null);
    assert.equal(value?.output, 10);
  }
);

test.each([Date.UTC(2026, 2, 30, 12), Date.UTC(2026, 9, 26, 12)])(
  "a skipped or repeated local hour before %i prevents either comparison",
  (now) => {
    for (const instant of [now, now + 24 * hour]) {
      assert.deepEqual(hourlyUsage(instant, zone, []), {
        unequalExposure: true,
        unmatchedHours: [2],
        hours: [],
      });
    }
  }
);

test.each([
  { name: "America/Santiago", cut: Date.UTC(2026, 8, 6, 4), label: 0 },
  { name: "America/Havana", cut: Date.UTC(2026, 2, 8, 5), label: 0 },
  { name: "America/Havana", cut: Date.UTC(2026, 10, 1, 4), label: 0 },
  { name: "Australia/Lord_Howe", cut: Date.UTC(2026, 3, 4, 13), label: 1 },
  { name: "Australia/Lord_Howe", cut: Date.UTC(2026, 9, 3, 13, 30), label: 2 },
])(
  "a clock change in $name affects only windows containing that date ($cut)",
  ({ name, cut, label }) => {
    const first = cut - 48 * hour;
    const rows = idle.map((_, i) =>
      row(first + i * quarter, { output: i + 1 })
    );
    const result = hourlyUsage(cut + 8 * hour, name, rows);
    assert.equal(result.unequalExposure, false);
    assert.equal(result.hours.length, 48);
    for (const [i, entry] of result.hours.entries()) {
      assert.equal(entry.from, first + i * hour);
      assert.equal(entry.to, first + (i + 1) * hour);
      assert.equal(entry.usage?.output, 16 * i + 10);
    }
    for (const offset of [32, 56]) {
      assert.deepEqual(hourlyUsage(cut + offset * hour, name, rows), {
        unequalExposure: true,
        unmatchedHours: [label],
        hours: [],
      });
    }
  }
);

test("a quarter-aligned offset keeps local hours distinct from UTC hours", () => {
  const cut = Date.UTC(2025, 11, 31, 18, 15);
  const rows = idle.map((_, i) => row(cut - (192 - i) * quarter));
  const result = hourlyUsage(cut, "Asia/Kathmandu", rows);
  assert.equal(result.hours.length, 48);
  assert.equal(result.hours[0]?.from, cut - 48 * hour);
  assert.equal(result.hours.at(-1)?.to, cut);
  assert.ok(result.hours.every((entry) => entry.usage?.attempts === 0));
});
