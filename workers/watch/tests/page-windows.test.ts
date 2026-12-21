import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { RouteReading, WindowReading } from "../src/readings.ts";
import { MINUTE, quarter, route } from "./status-data.ts";

const start = Date.UTC(2026, 0, 1);
const hour = 60 * MINUTE;
const day = 24 * hour;
const week = 7 * day;

const window = (
  at: number,
  bucket: string,
  periodMs: number,
  remaining: number,
  offset = 0
): WindowReading => ({
  bucket,
  periodMs,
  remaining,
  resetAt: start + offset + periodMs,
  observedAt: at,
  limit: 1000,
  reserved: 0,
  unit: "tokens",
  kind: "quota",
  cadence: "fixed",
  shared: false,
});

const providerView = (routes: (at: number) => readonly RouteReading[]) => {
  const history = [1, 2].map((q) => {
    const at = start + q * quarter - 45_000;
    return { at, regular: true, routes: routes(at) };
  });
  const [view] = pageStatus({
    now: start + 2 * quarter,
    history,
    incidents: [],
  }).providers;
  assert.ok(view);
  return view;
};

test("Claude and Codex use the worse of the session and weekly windows with different resets", () => {
  for (const [provider, session, weekly] of [
    ["claude", "five_hour", "seven_day"],
    ["codex", "primary", "secondary"],
  ] as const) {
    const read = (short: number, long: number) =>
      providerView((at) => [
        {
          ...route(provider, "slot", at, 0),
          windows: [
            window(at, session, 5 * hour, short),
            window(at, weekly, week, long, -2 * day),
          ],
        },
      ]);
    assert.equal(read(1000, 1000).level, "ok");
    assert.equal(read(1000, 200).level, "tight");
    assert.equal(read(200, 1000).level, "tight");
    assert.equal(read(1000, 0).level, "exhausted");
    assert.equal(read(0, 1000).level, "exhausted");
  }
});

const staggeredView = (left: number) =>
  providerView((at) => [
    {
      ...route("claude", "empty", at, 0),
      windows: [window(at, "a", 5 * hour, 0)],
    },
    {
      ...route("claude", "fresh", at, 0),
      windows: [window(at, "b", 5 * hour, left, -hour)],
    },
    { ...route("claude", "missing", at, 0), windows: [] },
  ]);

test("the best projected account wins across staggered resets and missing evidence", () => {
  assert.equal(staggeredView(1000).level, "ok");
  assert.equal(staggeredView(200).level, "tight");
  assert.equal(staggeredView(0).level, "unknown");
  assert.equal(staggeredView(1000).nextResetAt, null);
});

const metered = (
  at: number,
  account: string,
  sharedLeft: number,
  privateLeft: number
): RouteReading => ({
  ...route("gemini-api", account, at, 0),
  billing: "metered",
  windows: ["project", account].flatMap((scope) => {
    const shared = scope === "project";
    const offset = Math.floor((at - start) / MINUTE) * MINUTE;
    return [
      {
        ...window(at, `${scope}:rpm`, MINUTE, 1000, offset),
        shared,
        unit: "requests",
        kind: "rate" as const,
      },
      {
        ...window(at, `${scope}:tpm`, MINUTE, 1000, offset),
        shared,
        kind: "rate" as const,
      },
      {
        ...window(at, `${scope}:rpd`, day, shared ? sharedLeft : privateLeft),
        shared,
        unit: "requests",
        kind: "rate" as const,
        cadence: "calendar_day" as const,
        timeZone: "UTC",
      },
      {
        ...window(at, `${scope}:usd`, 31 * day, 1000),
        shared,
        kind: "spend" as const,
        unit: "micros",
        cadence: "calendar_month" as const,
        timeZone: "UTC",
      },
    ];
  }),
});

const meteredView = (shared: number) =>
  providerView((at) => [
    metered(at, "one", shared, 0),
    metered(at, "two", shared, 1000),
  ]);

test("eight Gemini limits per account keep shared constraints and ignore expired minutes", () => {
  assert.equal(meteredView(1000).level, "ok");
  assert.equal(meteredView(200).level, "tight");
  assert.equal(meteredView(0).level, "exhausted");
  assert.equal(meteredView(1000).nextResetAt, start + day);
});

test("only fresh future calendar resets compete across accounts and windows", () => {
  const at = start + 2 * quarter;
  const daily = {
    ...window(at, "daily", day, 1000),
    timeZone: "UTC",
    cadence: "calendar_day" as const,
  };
  const monthly = {
    ...window(at, "monthly", 31 * day, 1000),
    timeZone: "UTC",
    cadence: "calendar_month" as const,
  };
  const excluded = [
    window(at, "session", 5 * hour, 1000),
    { ...window(at, "unknown", hour, 1000), cadence: undefined },
    { ...daily, bucket: "expired", resetAt: start },
    { ...daily, bucket: "shifted", resetAt: start + day + 7 * MINUTE + 123 },
    { ...monthly, bucket: "missing-zone", timeZone: "" },
    {
      ...daily,
      bucket: "stale",
      observedAt: at - 2 * MINUTE,
      resetAt: start + day,
    },
  ];
  const read = (
    first: readonly WindowReading[],
    second: readonly WindowReading[]
  ) => {
    const routes = [
      { ...route("alpha", "one", at, 0), windows: [...excluded, ...first] },
      { ...route("alpha", "two", at, 0), windows: second },
    ];
    const [view] = pageStatus({
      now: at,
      history: [{ at, regular: true, routes }],
      incidents: [],
    }).providers;
    return view?.nextResetAt;
  };
  assert.equal(read([], []), null);
  assert.equal(read([monthly], []), start + 31 * day);
  assert.equal(read([], [daily]), start + day);
  assert.equal(read([monthly], [daily]), start + day);
});

test("a first request starting a fixed window leaves the entire view byte-identical", () => {
  const at = start + 2 * quarter + MINUTE;
  const neighbour = (started: boolean) =>
    pageStatus({
      now: at,
      incidents: [],
      history: [start + quarter, start + 2 * quarter, at].map((time) => {
        const active = started && time === at;
        const session = window(
          time,
          "five_hour",
          5 * hour,
          active ? 999 : 1000,
          at - start
        );
        return {
          at: time,
          regular: true,
          routes: [
            {
              ...route("claude", "only", time, 0),
              windows: [
                window(time, "seven_day", week, 1000),
                { ...session, resetAt: active ? session.resetAt : null },
              ],
            },
          ],
        };
      }),
    });
  const idle = neighbour(false);
  assert.equal(idle.providers[0]?.level, "ok");
  assert.equal(JSON.stringify(neighbour(true)), JSON.stringify(idle));
  assert.equal(idle.providers[0]?.nextResetAt, null);
});

test("an exhausted account beside missing, stale or disconnected evidence cannot establish exhaustion", () => {
  for (const evidence of ["windowless", "stale", "disconnected"]) {
    const view = providerView((at) => [
      {
        ...route("codex", "empty", at, 0),
        windows: [window(at, "primary", 5 * hour, 0)],
      },
      {
        ...route("codex", "other", at, 0),
        connected: evidence !== "disconnected",
        observedAt: evidence === "stale" ? at - 2 * MINUTE : at,
        windows:
          evidence === "windowless"
            ? []
            : [window(at, "primary", 5 * hour, 1000)],
      },
    ]);
    assert.equal(view.level, "unknown");
  }
});

test("capability timestamps on disconnected and unavailable slots cannot change another account's freshness", () => {
  // Each capture is 45 seconds before its close. Age the connected
  // route across the two-minute boundary without changing its window.
  for (const age of [74_999, 75_000]) {
    const read = (delay: number) =>
      providerView((at) => [
        {
          ...route("claude", "connected", at, 0),
          observedAt: at - age,
          windows: [window(at, "five_hour", 5 * hour, 1000)],
        },
        ...[false, true].map((unavailable) => ({
          ...route("claude", unavailable ? "unreadable" : "offline", at, 0),
          connected: false,
          healthy: false,
          unavailable,
          observedAt: at - delay,
          windows: [],
        })),
      ]);
    const current = read(0);
    assert.equal(current.paid, 3);
    assert.equal(current.healthy, 1);
    assert.equal(current.level, age === 75_000 ? "unknown" : "ok");
    assert.deepEqual(read(119_999), current);
  }
});
