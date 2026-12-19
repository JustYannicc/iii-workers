import assert from "node:assert/strict";

import {
  day,
  minute,
  provider,
  sample,
  training,
  week,
} from "./planning-data.ts";

type Event = readonly [number, number, number];
export const historyFor = (
  begin: number,
  weeks: number,
  events: readonly Event[],
  phase: number,
  shared: boolean,
  aligned = false,
  sharedDay = false
) => {
  const history = Array.from({ length: (weeks * week) / minute }, (_, m) => {
    const at = begin + m * minute;
    const [route] = sample(at, 0, 0).routes;
    assert.ok(route);
    const routes = ["a", "b"].map((account, index) => {
      const offset = phase + (aligned ? 0 : index * 5);
      const opening = m - ((m + 1440 - offset) % 1440);
      const since = m - (m % 10_080);
      let weekly = 0;
      let daily = 0;
      for (const [time, a, b] of events) {
        if (time <= m) {
          const debit = index === 0 ? a : b;
          if (time >= since) {
            weekly += shared ? a + b : debit;
          }
          if (time >= opening) {
            daily += sharedDay ? a + b : debit;
          }
        }
      }
      const windows = route.windows.map((w) =>
        w.periodMs === week
          ? {
              ...w,
              bucket: shared ? "long" : `long-${account}`,
              shared,
              limit: 1000,
              remaining: 1000 - weekly,
            }
          : {
              ...w,
              bucket: sharedDay ? "short" : account,
              shared: sharedDay,
              limit: 100,
              remaining: 100 - daily,
              resetAt: begin + opening * minute + day,
            }
      );
      return { ...route, account, windows };
    });
    return { at, routes };
  });
  const counters = training.counters
    .slice(0, (weeks * week) / (15 * minute))
    .map((c, index) => {
      const m = index * 15;
      const requests = events
        .filter(([time]) => time >= m && time < m + 15)
        .reduce((n, [, a, b]) => n + Number(a > 0) + Number(b > 0), 0);
      return {
        ...c,
        bucket: begin + m * minute,
        requests,
        provider: requests ? provider : "",
      };
    });
  const prices = training.policy.prices.map((p) => ({
    ...p,
    equivalentAccount: "a",
  }));
  return {
    ...training,
    history,
    counters,
    now: begin + weeks * week,
    policy: { ...training.policy, prices, reserve: 0.34 },
  };
};
