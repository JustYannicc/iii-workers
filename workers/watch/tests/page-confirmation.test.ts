import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { RouteReading } from "../src/readings.ts";
import { MINUTE, quarter, route } from "./status-data.ts";

const midnight = Date.UTC(2026, 1, 1);
const day = 1440 * MINUTE;

const replies = (
  accounts: (at: number, index: number) => readonly RouteReading[],
  delay = 45_000,
  indices = [-2, -1, 0, 1, 2]
) => {
  const history = indices.map((index) => {
    const at = midnight + index * quarter - delay;
    return { at, regular: true, routes: accounts(at, index) };
  });
  return history.map(({ at }, i) =>
    pageStatus({
      now: at + delay,
      history: history.slice(0, i + 1),
      incidents: [],
    })
  );
};

const monthly = (at: number, used: number): RouteReading => {
  const account = route("alpha", "meter", at, used);
  const january = at < midnight;
  return {
    ...account,
    billing: "metered",
    windows: account.windows.map((w) => ({
      ...w,
      cadence: "calendar_month",
      timeZone: "UTC",
      kind: "spend",
      unit: "micros",
      periodMs: (january ? 31 : 28) * day,
      resetAt: january ? midnight : midnight + 28 * day,
    })),
  };
};

const offline = (at: number): RouteReading => ({
  ...route("alpha", "other", at, 0),
  connected: false,
  healthy: false,
  windows: [],
});

// The UTC month refills while the Pacific day still has eight hours left.
const dailyReplies = (spent: boolean, limit: number) =>
  replies((at, index) => {
    const account = monthly(at, 0);
    const daily = account.windows.map((w) => ({
      ...w,
      bucket: "daily",
      cadence: "calendar_day" as const,
      timeZone: "America/Los_Angeles",
      kind: "rate" as const,
      unit: "requests",
      limit,
      remaining: spent && index >= 0 ? 0 : 1,
      periodMs: day,
      resetAt: midnight + 8 * 60 * MINUTE,
    }));
    return [
      { ...account, windows: [...account.windows, ...daily] },
      offline(at),
    ];
  });

test("spending the last daily request beside a disconnected account needs two closes even at monthly rollover", () => {
  for (const [limit, prior] of [
    [1, "ok"],
    [604, "tight"],
  ] as const) {
    const spent = dailyReplies(true, limit);
    assert.equal(
      JSON.stringify(spent[2]),
      JSON.stringify(dailyReplies(false, limit)[2])
    );
    assert.deepEqual(
      spent.map((v) => v.providers[0]?.level),
      ["unknown", prior, prior, "unknown", "unknown"]
    );
  }
});

const monthReplies = (used: number) =>
  replies((at) => [monthly(at, at < midnight ? 0 : used)], 0);

test("a fresh 603/604 at the instant a cycle starts does not clear confirmation", () => {
  const partial = monthReplies(1);
  assert.equal(partial[2]?.providers[0]?.level, "ok");
  assert.equal(JSON.stringify(partial), JSON.stringify(monthReplies(0)));
});

test("losing all usable evidence clears the level immediately and breaks the streak", () => {
  for (const loss of ["stale", "disconnected", "windowless"]) {
    const views = replies((at, index) => {
      const account = monthly(at, 0);
      if (index !== 0) {
        return [account, offline(at)];
      }
      if (loss === "stale") {
        return [
          {
            ...account,
            windows: account.windows.map((w) => ({
              ...w,
              observedAt: midnight - 2 * MINUTE,
            })),
          },
          offline(at),
        ];
      }
      return [
        { ...account, connected: loss !== "disconnected", windows: [] },
        offline(at),
      ];
    });
    assert.deepEqual(
      views.map((v) => v.providers[0]?.level),
      ["unknown", "ok", "unknown", "unknown", "ok"]
    );
  }
});

const pairedReplies = (cadence: "fixed" | "calendar_day", used: number) =>
  replies(
    (at, index) => {
      const account = route("alpha", "only", at, 0);
      const periodMs = cadence === "fixed" ? 300 * MINUTE : day;
      const remaining = index < 0 ? 604 : 604 - used;
      const windows = account.windows.flatMap((w) => [
        {
          ...w,
          bucket: "short",
          cadence,
          timeZone: "UTC",
          periodMs,
          resetAt: index < 0 ? midnight : midnight + periodMs,
          remaining,
        },
        {
          ...w,
          bucket: "weekly",
          periodMs: 7 * day,
          resetAt: midnight + 4 * day,
          observedAt: index === -1 ? at - 2 * MINUTE : at,
          remaining: cadence === "fixed" ? remaining : 604,
        },
      ]);
      return [{ ...account, windows }];
    },
    0,
    [-3, -2, -1, 0, 1, 2]
  );

for (const cadence of ["fixed", "calendar_day"] as const) {
  test(`a new ${cadence} balance cannot confirm uncertainty from a stale weekly window`, () => {
    const full = pairedReplies(cadence, 0);
    const partial = pairedReplies(cadence, 1);
    assert.deepEqual(
      full.map((v) => v.providers[0]?.level),
      ["unknown", "ok", "ok", "ok", "ok", "ok"]
    );
    assert.equal(JSON.stringify(partial), JSON.stringify(full));
  });
}

const pairedAccounts = (
  cadence: "fixed" | "calendar_day",
  used: number,
  reverse: boolean
) =>
  replies(
    (at, index) => {
      const empty = route("alpha", "empty", at, 604);
      const other = route("alpha", "other", at, index === -1 ? 604 : 0);
      const periodMs = cadence === "fixed" ? 300 * MINUTE : day;
      const weekly = {
        ...empty,
        windows: empty.windows.map((w) => ({
          ...w,
          periodMs: 7 * day,
          resetAt: midnight + 4 * day,
        })),
      };
      const refilled = {
        ...other,
        windows: other.windows.map((w) => ({
          ...w,
          cadence,
          timeZone: "UTC",
          periodMs,
          resetAt: index < 0 ? midnight : midnight + periodMs,
          remaining: index < 0 ? w.remaining : 604 - used,
        })),
      };
      return reverse ? [refilled, weekly] : [weekly, refilled];
    },
    0,
    [-3, -2, -1, 0, 1, 2]
  );

for (const cadence of ["fixed", "calendar_day"] as const) {
  test(`one unit used at a ${cadence} reset cannot confirm another account's exhaustion`, () => {
    for (const reverse of [false, true]) {
      const full = pairedAccounts(cadence, 0, reverse);
      const partial = pairedAccounts(cadence, 1, reverse);
      assert.deepEqual(
        full.map((v) => v.providers[0]?.level),
        ["unknown", "ok", "ok", "ok", "ok", "ok"]
      );
      assert.equal(JSON.stringify(partial), JSON.stringify(full));
    }
  });
}
