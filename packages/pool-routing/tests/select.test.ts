import { expect, it } from "vitest";

import { select, spendable } from "../src/index.ts";
import type { Route, Selection, Window } from "../src/index.ts";

const now = 1_000_000;
const window: Window = {
  bucket: "total",
  kind: "quota",
  limit: 100,
  remaining: 90,
  observedAt: now,
  periodMs: 600_000,
  resetAt: now + 600_000,
  shared: true,
  unit: "tokens",
};
const route: Route = {
  provider: "lab",
  account: "first",
  model: "one",
  aliases: [],
  restriction: null,
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 2,
  observedAt: now,
  windows: [window],
};
const other: Route = {
  ...route,
  account: "second",
  windows: [{ ...window, bucket: "other", remaining: 30 }],
};
const input: Selection = {
  routes: [route, other],
  now,
  maxAgeMs: 5000,
  estimate: { tokens: 10, requests: 1, micros: 2 },
  snapshot: { streams: [], charges: [] },
};

it("caps the cold score by the slowest window and gives a healthy pin priority", () => {
  const limited = {
    ...route,
    windows: [window, { ...window, bucket: "model", remaining: 15 }],
  };
  expect(select(input)).toBe(route);
  expect(select({ ...input, routes: [limited, other] })).toBe(other);
  expect(select({ ...input, pin: "first", routes: [limited, other] })).toBe(
    limited
  );
  expect(
    select({
      ...input,
      routes: [
        other,
        {
          ...limited,
          windows: [{ ...window, remaining: 10, resetAt: now + 1 }],
        },
      ],
    })?.account
  ).toBe("first");
});

it("counts a shared in-flight charge across accounts even when a reset intervenes", () => {
  const charge = {
    provider: "lab",
    bucket: "total",
    amount: 81,
    resetAt: now - 10,
    settledAt: null,
  };
  const snapshot = { ...input.snapshot, charges: [charge] };
  expect(
    select({
      ...input,
      routes: [route, { ...other, windows: [window] }],
      snapshot,
    })
  ).toBeUndefined();
  expect(
    spendable("lab", window, {
      ...snapshot,
      charges: [{ ...charge, settledAt: now }],
    })
  ).toBe(9);
  expect(
    spendable("lab", window, {
      ...snapshot,
      charges: [{ ...charge, settledAt: now - 1 }],
    })
  ).toBe(90);
  expect(spendable("different", window, snapshot)).toBe(90);
});

it("drops stale, disconnected, exhausted, unknown or malformed observations even for a pin", () => {
  for (const change of [
    { healthy: false },
    { connected: false },
    { observedAt: now - 5001 },
    { observedAt: now + 1 },
    { maxStreams: 0 },
    { windows: [] },
    { windows: [window, window] },
    ...[
      { observedAt: now - 5001 },
      { remaining: 9 },
      { remaining: Number.NaN },
      { remaining: 101 },
      { resetAt: now },
      { unit: "basis_points" as const },
      { periodMs: 0 },
    ].map((part) => ({ windows: [{ ...window, ...part }] })),
  ]) {
    expect(
      select({
        ...input,
        pin: "first",
        routes: [{ ...route, ...change }, other],
      })
    ).toBe(other);
  }
});

it("rejects saturated or throttled pins and breaks equal cold scores by fewer streams", () => {
  const stream = { account: "first", provider: "lab", count: 1, retryAt: 0 };
  const choose = (count: number, retryAt: number, pin?: string) =>
    select({
      ...input,
      pin,
      routes: [route, { ...other, windows: [window] }],
      snapshot: { charges: [], streams: [{ ...stream, count, retryAt }] },
    })?.account;
  expect(choose(1, 0)).toBe("second");
  expect(choose(2, 0, "first")).toBe("second");
  expect(choose(0, now + 1, "first")).toBe("second");
  expect(choose(1, now, "first")).toBe("first");
});

it("requires both metered limits and picks the least busy account without reset scoring", () => {
  const rate: Window = { ...window, kind: "rate", unit: "requests" };
  const spend: Window = {
    ...window,
    bucket: "budget",
    kind: "spend",
    unit: "micros",
  };
  const metered: Route = {
    ...route,
    billing: "metered",
    windows: [rate, spend],
  };
  const second = {
    ...metered,
    account: "second",
    windows: [rate, { ...spend, bucket: "limit", remaining: 2 }],
  };
  const usage = {
    ...input,
    routes: [metered, second],
    snapshot: {
      charges: [],
      streams: [{ account: "first", provider: "lab", count: 1, retryAt: 0 }],
    },
  };
  expect(select(usage)).toBe(second);
  expect(select({ ...usage, pin: "first" })).toBe(metered);
  for (const windows of [
    [rate],
    [spend],
    [rate, { ...spend, remaining: 1 }],
    [spend, { ...rate, remaining: 0 }],
  ]) {
    expect(
      select({ ...usage, routes: [{ ...metered, windows }] })
    ).toBeUndefined();
  }
});

it("refuses inconsistent shared readings and cross-account reuse of private buckets", () => {
  const own = { ...window, shared: false };
  const privateRoute = { ...route, windows: [own] };
  expect(
    select({ ...input, routes: [privateRoute, { ...other, windows: [own] }] })
  ).toBeUndefined();
  expect(
    select({
      ...input,
      routes: [route, { ...other, windows: [{ ...window, remaining: 5 }] }],
    })
  ).toBeUndefined();
  expect(
    select({
      ...input,
      routes: [
        privateRoute,
        { ...other, windows: [{ ...own, bucket: "second" }] },
      ],
    })
  ).toBe(privateRoute);
});
