import assert from "node:assert/strict";

import { Rational } from "effect";
import { test } from "vitest";

import { projectCalendarSpend } from "../src/calendar-spend.ts";
import type { CalendarSpendInput } from "../src/calendar-spend.ts";
import { buildPlan } from "../src/planning.ts";
import { training } from "./planning-data.ts";

const at = Date.parse;
const jan = at("2026-12-31T23:00Z");
const feb = at("2027-01-31T23:00Z");
const cutoff = at("2027-02-14T23:00Z");
const mar = at("2027-02-28T23:00Z");
const nextJan = at("2027-12-31T23:00Z");
const paid = {
  from: feb,
  to: cutoff,
  complete: true,
  fixedUsd: 25,
  meteredMicros: 140_000_000,
};
const due = { at: at("2027-02-24T23:00Z"), usd: 15 };
const rest = {
  from: cutoff,
  to: mar,
  complete: true,
  commitments: [due],
  meteredMicrosPerWeek: 70_000_000,
};
const input = {
  scope: "pool",
  zone: "Europe/Berlin",
  asOf: cutoff,
  beforeMonth: {
    ...paid,
    from: jan,
    to: feb,
    fixedUsd: 40,
    meteredMicros: 310_000_000,
  },
  monthToDate: paid,
  monthRemaining: rest,
  afterMonth: {
    ...rest,
    from: mar,
    to: nextJan,
    commitments: [{ at: mar, usd: 400 }],
  },
} satisfies CalendarSpendInput;
const missing = { calendarMonthUsd: null, calendarYearUsd: null };
const check = (actual: Rational.Rational | null, n: bigint, d = 1n) => {
  assert.deepEqual(actual, Rational.makeUnsafe(n, d));
};

test("combines accrued costs with only the commitments and dates still ahead", () => {
  const result = projectCalendarSpend(input);
  check(result.calendarMonthUsd, 320n);
  check(result.calendarYearUsd, 4130n);
  const incomplete = projectCalendarSpend({ ...input, afterMonth: null });
  check(incomplete.calendarMonthUsd, 320n);
  assert.equal(incomplete.calendarYearUsd, null);
  const gap = projectCalendarSpend({
    ...input,
    beforeMonth: { ...input.beforeMonth, to: feb - 1 },
  });
  check(gap.calendarMonthUsd, 320n);
  assert.equal(gap.calendarYearUsd, null);
});

test("keeps decimal USD and fractional micros exact at the cutoff", () => {
  const result = projectCalendarSpend({
    ...input,
    asOf: mar - 86_400_000,
    monthToDate: {
      ...paid,
      to: mar - 86_400_000,
      fixedUsd: 0.1,
      meteredMicros: 0,
    },
    monthRemaining: {
      ...rest,
      from: mar - 86_400_000,
      commitments: [{ at: mar - 86_400_000, usd: 0.2 }],
      meteredMicrosPerWeek: 1,
    },
  });
  check(result.calendarMonthUsd, 2_100_001n, 7_000_000n);
});

test.each([
  ["Europe/Berlin", "2027-02-28T23:00Z", "2027-03-31T22:00Z", 31],
  ["Europe/Berlin", "2027-09-30T22:00Z", "2027-10-31T23:00Z", 31],
  ["+05", "2027-01-31T19:00Z", "2027-02-28T19:00Z", 28],
  ["UTC", "2028-02-01T00:00Z", "2028-03-01T00:00Z", 29],
  ["UTC", "2027-02-01T00:00Z", "2027-03-01T00:00Z", 28],
] as const)(
  "counts local dates across %s from %s",
  (zone, start, end, days) => {
    const from = at(start);
    const result = projectCalendarSpend({
      scope: "pool",
      zone,
      asOf: from,
      monthToDate: {
        from,
        to: from,
        complete: true,
        fixedUsd: 0,
        meteredMicros: 0,
      },
      monthRemaining: {
        from,
        to: at(end),
        complete: true,
        commitments: [],
        meteredMicrosPerWeek: 7_000_000,
      },
    });
    check(result.calendarMonthUsd, BigInt(days));
    assert.equal(result.calendarYearUsd, null);
  }
);

test("rejects unverified coverage, invalid units and ambiguous dates", () => {
  for (const change of [
    { zone: "Invalid/Place" },
    { zone: "UTC" },
    { asOf: cutoff + 1 },
    { asOf: Number.MAX_SAFE_INTEGER },
    { monthToDate: null },
    { monthRemaining: null },
    ...[
      { to: cutoff + 1 },
      { from: feb - 1 },
      { complete: false },
      { fixedUsd: -1 },
      { meteredMicros: 1.5 },
      { meteredMicros: Number.MAX_SAFE_INTEGER + 1 },
    ].map((value) => ({ monthToDate: { ...paid, ...value } })),
    ...[
      { from: cutoff + 1 },
      { to: mar - 1 },
      { complete: false },
      { meteredMicrosPerWeek: Number.NaN },
      { meteredMicrosPerWeek: -1 },
      { commitments: [due, due] },
      { commitments: [{ ...due, usd: Number.POSITIVE_INFINITY }] },
      ...[cutoff - 86_400_000, cutoff + 1, mar].map((instant) => ({
        commitments: [{ ...due, at: instant }],
      })),
    ].map((value) => ({ monthRemaining: { ...rest, ...value } })),
  ]) {
    assert.deepEqual(projectCalendarSpend({ ...input, ...change }), missing);
  }
  const invoice = { ...input, invoiceUsd: 1 };
  assert.deepEqual(projectCalendarSpend(invoice), missing);
  const extra = { ...input, monthToDate: { ...paid, apiEquivalentUsd: 1 } };
  assert.deepEqual(projectCalendarSpend(extra), missing);
});

test("zero is explicit even in empty January and December segments", () => {
  for (const [from, to] of [
    [jan, feb],
    [at("2027-11-30T23:00Z"), nextJan],
  ] as const) {
    const zero = { fixedUsd: 0, meteredMicros: 0, complete: true };
    const none = { commitments: [], meteredMicrosPerWeek: 0, complete: true };
    const example = {
      ...input,
      asOf: from,
      beforeMonth: { ...zero, from: jan, to: from },
      monthToDate: { ...zero, from, to: from },
      monthRemaining: { ...none, from, to },
      afterMonth: { ...none, from: to, to: nextJan },
    };
    check(projectCalendarSpend(example).calendarYearUsd, 0n);
    assert.deepEqual(
      projectCalendarSpend({
        ...example,
        monthToDate: { ...example.monthToDate, fixedUsd: 1 },
      }),
      missing
    );
  }
});

test("a capacity scenario does not purchase the next cohort's accounts", () => {
  const { projection } = buildPlan(training, [4]);
  const [current, next] = projection.stages;
  assert.equal(current?.monthEndUsd, 50);
  assert.equal(next?.incrementalMonthlyUsd, 25);
  assert.equal(projection.asOf, training.now);
  const result = projectCalendarSpend({
    scope: "pool",
    zone: training.policy.zone,
    asOf: training.now,
    monthToDate: {
      from: at("2026-11-30T23:00Z"),
      to: training.now,
      complete: true,
      fixedUsd: 25,
      meteredMicros: 0,
    },
    monthRemaining: {
      from: training.now,
      to: jan,
      complete: true,
      commitments: [{ at: training.now, usd: 25 }],
      meteredMicrosPerWeek: 0,
    },
  });
  check(result.calendarMonthUsd, 50n);
  assert.equal(result.calendarYearUsd, null);
});

test("a commitment on the month boundary belongs only to the later period", () => {
  const next = input.afterMonth;
  for (const change of [
    { complete: false },
    { from: mar - 1 },
    { commitments: [due] },
    { commitments: [{ at: nextJan, usd: 400 }] },
    { commitments: [...next.commitments, ...next.commitments] },
  ]) {
    const result = projectCalendarSpend({
      ...input,
      afterMonth: { ...next, ...change },
    });
    check(result.calendarMonthUsd, 320n);
    assert.equal(result.calendarYearUsd, null);
  }
});

test("does not assume a date that a calendar skipped", () => {
  const from = at("2011-12-01T10:00Z");
  const result = projectCalendarSpend({
    scope: "pool",
    zone: "Pacific/Apia",
    asOf: from,
    monthToDate: { ...paid, from, to: from, fixedUsd: 0, meteredMicros: 0 },
    monthRemaining: {
      ...rest,
      from,
      to: at("2011-12-31T10:00Z"),
      commitments: [],
    },
  });
  assert.deepEqual(result, missing);
});
