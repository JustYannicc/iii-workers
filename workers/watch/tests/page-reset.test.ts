import assert from "node:assert/strict";

import { test } from "vitest";

import { pageStatus } from "../src/page-status.ts";
import type { RouteReading, WindowReading } from "../src/readings.ts";
import { MINUTE, route } from "./status-data.ts";

const hour = 60 * MINUTE;
const day = 24 * hour;
const start = Date.UTC(2026, 0, 2);
const at = start + 31 * MINUTE;
const daily: WindowReading = {
  bucket: "daily",
  unit: "requests",
  kind: "rate",
  cadence: "calendar_day",
  timeZone: "America/Los_Angeles",
  observedAt: at,
  periodMs: day,
  resetAt: start + 8 * hour,
  shared: true,
  limit: 10_000,
  remaining: 9999,
  reserved: 0,
};
const monthly: WindowReading = {
  ...daily,
  bucket: "monthly",
  unit: "micros",
  kind: "spend",
  cadence: "calendar_month",
  timeZone: "UTC",
  periodMs: 31 * day,
  resetAt: Date.UTC(2026, 1, 1),
};
const slot = (
  time: number,
  windows: readonly WindowReading[]
): RouteReading => ({
  ...route("gemini-api", "one", time, 0),
  model: "gemini-3.6-flash",
  billing: "metered",
  windows,
});
const reset = (time: number, routes: readonly RouteReading[], now = time) =>
  pageStatus({
    now,
    incidents: [],
    history: [{ at: time, regular: true, routes }],
  }).providers[0]?.nextResetAt;

test("first reporting a day or month cannot change a byte of the idle view", () => {
  for (const provider of ["gemini-api", "undeclared"]) {
    for (const [idle, used] of [
      [[], [daily]],
      [[], [monthly]],
      [[monthly], [monthly, daily]],
    ] as const) {
      const read = (first: boolean) =>
        pageStatus({
          now: at,
          incidents: [],
          history: [at - MINUTE, at].map((time) => {
            const windows = first && time === at ? used : idle;
            const sample = slot(
              time,
              windows.map((w) => ({
                ...w,
                observedAt: time,
                remaining: first && time === at ? 9999 : 10_000,
              }))
            );
            return {
              at: time,
              regular: true,
              routes: [
                { ...sample, provider, observedAt: windows.length ? time : 0 },
              ],
            };
          }),
        });
      const before = read(false);
      assert.equal(JSON.stringify(read(true)), JSON.stringify(before));
      assert.equal(
        before.providers[0]?.nextResetAt,
        provider === "gemini-api" ? daily.resetAt : null
      );
    }
  }
});

test("the earlier declared reset advances without waiting for a new balance", () => {
  const feb = Date.UTC(2026, 1, 1);
  for (const [boundary, next] of [
    [start + 8 * hour, start + 8 * hour + day],
    [feb, feb + 8 * hour],
    [Date.UTC(2026, 2, 8, 8), Date.UTC(2026, 2, 9, 7)],
    [Date.UTC(2026, 10, 1, 7), Date.UTC(2026, 10, 2, 8)],
  ] as const) {
    const last = boundary - MINUTE;
    const window = {
      ...(boundary === feb ? monthly : daily),
      observedAt: last,
      resetAt: boundary,
    };
    const rows = [slot(last, [window])];
    assert.equal(reset(last, rows), boundary);
    assert.equal(reset(last, rows, boundary), next);
    assert.equal(reset(boundary, [slot(boundary, [])]), next);
  }
});

test("only a connected account on the declared metered model qualifies", () => {
  const account = slot(at, [daily]);
  for (const change of [
    { connected: false },
    { unavailable: true },
    { billing: "quota" as const },
    { model: "other" },
    { provider: "other" },
  ]) {
    assert.equal(reset(at, [{ ...account, ...change }]), null);
  }
  assert.equal(reset(at, [{ ...account, healthy: false }]), daily.resetAt);
});

test("one conflicting schedule withholds the entire provider reset", () => {
  const peer = { ...slot(at, [daily, monthly]), account: "two" };
  for (const conflict of [
    { ...daily, timeZone: "UTC", resetAt: start + day },
    { ...daily, timeZone: "America/Vancouver" },
    { ...daily, cadence: undefined },
    { ...daily, timeZone: "" },
    {
      ...daily,
      cadence: "fixed" as const,
      timeZone: "UTC",
      periodMs: MINUTE,
      resetAt: at + MINUTE,
      unit: "micros",
    },
    { ...daily, kind: "spend" as const },
    { ...daily, unit: "tokens" },
    { ...daily, observedAt: at + 1 },
    { ...daily, periodMs: day - 1 },
    { ...daily, resetAt: start + 8 * hour + 1 },
    { ...daily, resetAt: start + 8 * hour + day },
    { ...monthly, timeZone: "Europe/London" },
    { ...monthly, kind: "rate" as const },
    { ...monthly, unit: "requests" },
    { ...monthly, resetAt: null },
    { ...monthly, periodMs: 30 * day },
    { ...monthly, cadence: "fixed" as const },
    {
      ...daily,
      cadence: "fixed" as const,
      timeZone: "UTC",
      periodMs: 5 * hour,
      resetAt: at + 5 * hour,
    },
  ]) {
    assert.equal(
      reset(at, [peer, slot(at, [conflict])]),
      null,
      JSON.stringify(conflict)
    );
  }
});
