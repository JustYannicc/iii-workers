import assert from "node:assert/strict";

import { test } from "vitest";

import { SAMPLE_NOW } from "../ui/fixtures/sample.ts";
import { enoughRows } from "../ui/src/pool/enough-accounts.ts";
import type { Account, LimitWindow } from "../ui/src/types.ts";

const day = 86_400_000;
const stamp = (offset: number) => new Date(SAMPLE_NOW + offset).toISOString();
const weekly = {
  name: "7d",
  usedPercent: 100,
  leftPercent: 0,
  resetsAt: stamp(2 * day),
};

const spent = (index: number, window: LimitWindow = weekly): Account => ({
  index: String(index),
  kind: "claude",
  email: `member-${index}@example.com`,
  label: "Example",
  plan: "max",
  enabled: true,
  available: false,
  status: "active",
  cooldowns: [],
  limits: { observedAt: stamp(0), signals: {}, windows: [window] },
  modelLimits: {},
});

const row = (
  accounts: readonly Account[],
  accountRead: "current" | "failed" | "refreshing" = "current"
) => {
  const [first] = enoughRows(
    { accounts, accountRead, providers: [] },
    undefined,
    undefined,
    SAMPLE_NOW,
    false,
    false,
    { locale: "en-GB", timeZone: "UTC" }
  );
  assert.ok(first);
  return first;
};

test.each([
  [1, 1],
  [3, 2],
  [10, 4],
] as const)(
  "%i accounts spent in five days need about %i more through day seven",
  (serving, count) => {
    const result = row(Array.from({ length: serving }, (_, i) => spent(i)));
    assert.equal(result.verdict?.chip, "Tight");
    assert.deepEqual(result.shortfall, { count, until: SAMPLE_NOW + 2 * day });
    assert.equal(
      result.verdict.text,
      `At this week’s pace, about ${count} more ${count === 1 ? "account" : "accounts"} until 16.03.2026, 12:00.`
    );
  }
);

test("only serving accounts count, up to the first reset even when one was empty for days", () => {
  const early = spent(0);
  const accounts = [
    spent(1, { ...weekly, resetsAt: stamp(3 * day) }),
    { ...spent(2), enabled: false, plan: "other" },
    { ...spent(3), status: "unauthorized", plan: "other" },
    { ...early, limits: { ...early.limits, observedAt: stamp(-3 * day) } },
    spent(4, { ...weekly, resetsAt: stamp(4 * day) }),
  ];
  const expected = { count: 2, until: SAMPLE_NOW + 2 * day };
  assert.deepEqual(row(accounts).shortfall, expected);
  assert.deepEqual(row(accounts.toReversed()).shortfall, expected);
});

test.each([
  [-4, 10],
  [-3, 10],
  [-1, 5],
  [0, 4],
] as const)(
  "ten accounts last reported empty %i days from now need about %i",
  (offset, count) => {
    const accounts = Array.from({ length: 10 }, (_, i) => {
      const account = spent(i);
      return {
        ...account,
        limits: {
          ...account.limits,
          observedAt: stamp((i === 0 ? offset : -4) * day),
        },
      };
    });
    assert.deepEqual(row(accounts).shortfall, {
      count,
      until: SAMPLE_NOW + 2 * day,
    });
    assert.deepEqual(
      row(accounts.toReversed()).shortfall,
      row(accounts).shortfall
    );
  }
);

test("a numeric weekly reading above 100% still represents one allowance", () => {
  assert.deepEqual(
    row([spent(0, { ...weekly, usedPercent: 100.04 })]).shortfall,
    {
      count: 1,
      until: SAMPLE_NOW + 2 * day,
    }
  );
});

const estimate = (remaining: number) =>
  row([spent(0, { ...weekly, resetsAt: stamp(remaining) })]).shortfall;

test("two full days are required and stray seconds cannot add a whole account", () => {
  assert.deepEqual(estimate(5 * day + 1), { reason: "too-early" });
  for (const [remaining, count] of [
    [5 * day, 3],
    [3.5 * day + 1000, 1],
    [3.5 * day + 60_000, 2],
    [1, 1],
  ] as const) {
    assert.deepEqual(estimate(remaining), {
      count,
      until: SAMPLE_NOW + remaining,
    });
  }
  assert.deepEqual(estimate(0), { reason: "incomplete" });
});

test("mixed, unknown or possibly shared allowances cannot give a count", () => {
  const first = spent(0);
  const other = spent(1);
  for (const [change, reason] of [
    [{ plan: "plus" }, "mixed-plans"],
    [{ plan: " " }, "unknown-plan"],
    [{ email: " MEMBER-0@example.com " }, "uncertain-allowances"],
    [{ email: "" }, "uncertain-allowances"],
    [{ index: "0" }, "uncertain-allowances"],
  ] as const) {
    const result = row([first, { ...other, ...change }]);
    assert.deepEqual(result.shortfall, { reason });
    assert.match(result.verdict?.text ?? "", /no estimate/u);
  }
  assert.match(
    row([first, { ...other, plan: "plus" }]).verdict?.text ?? "",
    /Plans differ/u
  );
});

test("a pending or failed read withholds the estimate without claiming the weekly reading is incomplete", () => {
  const first = spent(0);
  for (const reason of ["refreshing", "failed"] as const) {
    assert.deepEqual(row([first], reason).shortfall, { reason });
  }
  const invalid = row([spent(0, { ...weekly, limitReached: false })]);
  assert.deepEqual(invalid.shortfall, { reason: "incomplete" });
  assert.match(invalid.verdict?.text ?? "", /No complete weekly reading/u);
});

test("only numeric exhaustion of the common week counts", () => {
  const first = spent(0);
  const { limits } = first;
  for (const change of [
    { observedAt: stamp(1) },
    { observedAt: stamp(-6 * day) },
    { observedAt: "" },
    { status: "error" },
    { windows: [weekly, weekly] },
    { windows: [{ name: "7d", status: "rejected", resetsAt: stamp(day) }] },
    { windows: [{ ...weekly, resetsAt: "" }] },
    { windows: [{ ...weekly, usedPercent: 99.99, leftPercent: 0.01 }] },
    {
      windows: [
        { ...weekly, name: "5h" },
        { ...weekly, name: "7d_opus" },
      ],
    },
    { windows: [{ ...weekly, name: "7d_fable" }] },
  ]) {
    const result = row([{ ...first, limits: { ...limits, ...change } }]);
    assert.ok("reason" in result.shortfall);
    assert.doesNotMatch(result.verdict?.text ?? "", /more account/u);
  }
  const codex = (windowMinutes: number) => ({
    ...spent(0, { ...weekly, name: "secondary", windowMinutes }),
    kind: "codex",
    plan: "plus",
  });
  assert.deepEqual(row([codex(10_080)]).shortfall, {
    count: 1,
    until: SAMPLE_NOW + 2 * day,
  });
  assert.ok("reason" in row([codex(300)]).shortfall);
});

test("a five-hour projection can be Tight without a weekly shortfall", () => {
  const [first] = enoughRows(
    {
      accounts: [
        {
          ...spent(0, { ...weekly, usedPercent: 70, leftPercent: 30 }),
          available: true,
        },
      ],
      providers: [],
    },
    {
      ok: true,
      value: {
        to: SAMPLE_NOW,
        windows: [],
        forecasts: [
          {
            provider: "claude",
            windowSeconds: 18_000,
            status: "estimated",
            history: { completedWeeks: 4 },
            reasons: [],
            points: [],
            runsOutAt: SAMPLE_NOW + 60_000,
          },
        ],
      },
    },
    undefined,
    SAMPLE_NOW
  );
  assert.equal(first?.verdict?.chip, "Tight");
  assert.match(first.verdict.text, /5-hour limit/u);
  assert.deepEqual(first.shortfall, { reason: "quota-left" });
});
