import assert from "node:assert/strict";

import type { JsonObject } from "effect/Schema";
import { test } from "vitest";

import { checkCalendarSpend } from "../src/check-calendar-spend.ts";
import example from "./calendar-spend.example.json" with { type: "json" };

const text = JSON.stringify(example);
const check = (input: JsonObject) =>
  checkCalendarSpend(Buffer.from(JSON.stringify(input)));
const paid = example.monthToDate;
const due = example.monthRemaining;
const year = {
  ...example,
  period: "year",
  beforeMonth: {
    ...paid,
    from: "2027-01-01",
    to: paid.from,
    fixedUsd: 40,
    meteredMicros: 310_000_000,
  },
  afterMonth: {
    ...due,
    from: due.to,
    to: "2028-01-01",
    commitments: [{ at: due.to, usd: 400 }],
  },
};

test("prints just the requested calendar total with its currency", () => {
  assert.deepEqual(check(example), {
    period: "month",
    currency: "USD",
    amount: "320",
  });
  assert.deepEqual(check(year), {
    period: "year",
    currency: "USD",
    amount: "4130",
  });
});

test("the final local date gets one seventh of a week, down to fractional micros", () => {
  const asOf = "2027-02-28";
  const last = {
    ...example,
    asOf,
    monthToDate: { ...paid, to: asOf, fixedUsd: 0.1, meteredMicros: 0 },
    monthRemaining: {
      ...due,
      from: asOf,
      commitments: [{ at: asOf, usd: 0.2 }],
      meteredMicrosPerWeek: 1,
    },
  };
  assert.equal(check(last)?.amount, "2100001/7000000");
  assert.equal(
    check({
      ...last,
      monthRemaining: {
        ...last.monthRemaining,
        commitments: [{ at: due.to, usd: 1 }],
      },
    }),
    null
  );
});

test.each(["03", "10"])(
  "counts all 31 local dates in Berlin month %s",
  (month) => {
    const from = `2027-${month}-01`;
    const to = month === "03" ? "2027-04-01" : "2027-11-01";
    const input = {
      ...example,
      zone: "Europe/Berlin",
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
        to,
        complete: true,
        commitments: [],
        meteredMicrosPerWeek: 7_000_000,
      },
    };
    assert.equal(check(input)?.amount, "31");
    assert.equal(
      check({
        ...input,
        monthRemaining: { ...input.monthRemaining, meteredMicrosPerWeek: 0 },
      })?.amount,
      "0"
    );
  }
);

test("a year needs its own complete coverage and never falls back to a month", () => {
  for (const change of [
    { beforeMonth: null },
    { beforeMonth: { ...year.beforeMonth, to: "2027-01-31" } },
    { afterMonth: { ...year.afterMonth, complete: false } },
    {
      afterMonth: {
        ...year.afterMonth,
        commitments: [{ at: due.to, usd: null }],
      },
    },
    { period: "month" },
  ]) {
    assert.equal(check({ ...year, ...change }), null);
  }
  assert.equal(check({ ...example, period: "year" }), null);
});

test("withholds unknown or incomplete costs, extra fields and invalid dates", () => {
  for (const change of [
    { schema: "other" },
    { scope: "team" },
    { currency: "CHF" },
    { period: "annual" },
    { zone: "Invalid/Place" },
    { asOf: "2027-02-29" },
    { asOf: "2027-02-15T00:00Z" },
    { annualUsd: 1 },
    { monthToDate: null },
    { monthRemaining: null },
  ]) {
    assert.equal(check({ ...example, ...change }), null);
  }
  for (const change of [
    { complete: false },
    { from: "2027-02-02" },
    { to: "2027-02-14" },
    { fixedUsd: null },
    { fixedUsd: -1 },
    { meteredMicros: 0.5 },
    { meteredMicros: Number.MAX_SAFE_INTEGER + 1 },
    { label: "unexpected" },
  ]) {
    assert.equal(
      check({ ...example, monthToDate: { ...paid, ...change } }),
      null
    );
  }
  for (const change of [
    { complete: false },
    { commitments: null },
    { meteredMicrosPerWeek: null },
    { meteredMicrosPerWeek: -1 },
    { commitments: [...due.commitments, ...due.commitments] },
    { commitments: [{ at: "2027-02-29", usd: 1 }] },
    { commitments: [{ at: due.from, usd: 1, memo: "unexpected" }] },
    { commitments: [{ at: due.from }] },
  ]) {
    assert.equal(
      check({ ...example, monthRemaining: { ...due, ...change } }),
      null
    );
  }
});

test("rejects duplicate keys, lossy numbers, malformed UTF-8 and oversized input", () => {
  for (const bytes of [
    Buffer.from(text.replace('"currency":"USD",', "")),
    Buffer.from(text.replace('"period":"month",', "")),
    Buffer.from(text.replace('"USD"', '"EUR","currency":"USD"')),
    Buffer.from(text.replace('"usd":15', '"usd":0,"usd":15')),
    Buffer.from(text.replace('"fixedUsd":25', '"fixedUsd":25.000000000000001')),
    Buffer.from("{"),
    Buffer.concat([Buffer.from(text), Buffer.of(255)]),
    Buffer.from(text.padEnd(2 * 1024 * 1024 + 1)),
  ]) {
    assert.equal(checkCalendarSpend(bytes), null);
  }
});
