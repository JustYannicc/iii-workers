import type { Evidence } from "../src/planning.ts";
import type { PolicyValues } from "../src/policy.ts";
import type { Reading, RouteReading } from "../src/readings.ts";

const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;
const start = Date.parse("2026-12-13T23:00:00Z");
const from = start + 2 * week;

const provider = "alpha";
const priorPolicy: PolicyValues = {
  annualLimit: null,
  otherMonthlyUsd: 0,
  failureRate: 0.05,
  reserve: 0.2,
  weekStartsOn: 1,
  zone: "Europe/Berlin",
  prices: [
    {
      provider,
      equivalentAccount: "slot",
      priceAsOf: from - minute,
      monthlyUsdPerAccount: 25,
      fixedMonthlyUsd: 0,
    },
  ],
};

const sample = (at: number, used: number, spentToday: number): Reading => {
  const common = {
    cadence: "fixed" as const,
    kind: "quota" as const,
    observedAt: at,
    unit: "tokens",
    shared: false,
    reserved: 0,
  };
  const route: RouteReading = {
    provider,
    account: "slot",
    model: "base",
    connected: true,
    healthy: true,
    observedAt: at,
    maxStreams: 2,
    streams: 0,
    billing: "quota",
    windows: [
      {
        ...common,
        bucket: "weekly",
        limit: 100,
        remaining: 100 - used,
        periodMs: week,
        resetAt: at - ((at - start) % week) + week,
      },
      {
        ...common,
        bucket: "short",
        limit: 50,
        remaining: 50 - spentToday,
        periodMs: day,
        resetAt: at - ((at - start) % day) + day,
      },
    ],
  };
  return { at, routes: [route] };
};

const sealed = (begin: number, end: number) =>
  Array.from({ length: (end - begin) / (15 * minute) }, (_, i) => ({
    bucket: begin + i * 15 * minute,
    provider: "",
    requests: 0,
    failures: 0,
    blocked: 0,
    throttles: 0,
  }));
// Seventeen five-token loads. Two daily cycles measure the same
// work as the weekly counter. Day seven starts with a fresh balance.
const fullWeek = (begin: number) =>
  Array.from({ length: week / minute }, (_, index) => {
    const first = Math.max(0, Math.min(10, index - 4 * 1440 - 600)) * 5;
    const second = Math.max(0, Math.min(7, index - 5 * 1440 - 600)) * 5;
    const today = index < 5 * 1440 ? first : second;
    return sample(
      begin + index * minute,
      first + second,
      index < 6 * 1440 ? today : 0
    );
  });

const duplicate = (row: Reading): Reading => ({
  ...row,
  routes: [
    ...row.routes,
    ...row.routes.map((route) => ({
      ...route,
      account: "added",
      windows: route.windows.map((window) => ({
        ...window,
        bucket: `${window.bucket}-added`,
      })),
    })),
  ],
});

const latest = sample(from, 0, 0);
const training: Evidence = {
  now: from,
  policy: priorPolicy,
  counters: sealed(start, from),
  history: [...fullWeek(start), ...fullWeek(start + week), duplicate(latest)],
  roster: {
    since: start,
    intervals: [{ team: "team", from: start, to: null, enrolled: 4 }],
  },
};

export {
  day,
  duplicate,
  from,
  minute,
  provider,
  sample,
  start,
  training,
  week,
};
