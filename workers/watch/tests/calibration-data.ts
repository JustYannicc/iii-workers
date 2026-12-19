import type { Evidence } from "../src/planning.ts";
import {
  day,
  from,
  minute,
  provider,
  sample,
  start,
  training,
  week,
} from "./planning-data.ts";

const to = from + week;

// A quieter week follows a full week. Each five-token load debits both
// the short and the weekly limit. Keep the two counters in the same unit.
const series = (begin: number, loads: number) =>
  Array.from({ length: week / minute }, (_, i) => {
    const at = begin + i * minute;
    const used = Math.max(0, Math.min(loads, i - 4 * 1440 - 600)) * 5;
    const today = i < 5 * 1440 ? used : 0;
    const row = sample(at, used, today);
    return {
      at,
      routes: row.routes.map((route) => ({
        ...route,
        windows: route.windows.map((w) =>
          w.bucket === "weekly"
            ? { ...w, limit: 1000, remaining: 1000 - used }
            : { ...w, limit: 100, remaining: 100 - today }
        ),
      })),
    };
  });

const totals = (begin: number, loads: number) =>
  training.counters.slice(0, week / (15 * minute)).map((row) => {
    const bucket = begin + row.bucket - start;
    const offset = (bucket - begin - 4 * day) / minute - 600;
    const requests = Math.max(
      0,
      Math.min(loads + 1, offset + 15) - Math.max(1, offset)
    );
    return { ...row, bucket, requests, provider: requests > 0 ? provider : "" };
  });

export const past: Evidence = {
  ...training,
  history: [...series(start, 17), ...series(start + week, 4)],
  counters: [...totals(start, 17), ...totals(start + week, 4)],
};

export const actual: Evidence = {
  now: to,
  policy: {
    ...past.policy,
    prices: past.policy.prices.map((price) => ({ ...price, priceAsOf: to })),
  },
  history: series(from, 19),
  counters: totals(from, 19),
  roster: {
    since: start,
    intervals: [
      { team: "team", from: start, to: from + 3 * day, enrolled: 4 },
      { team: "team", from: from + 3 * day, to: null, enrolled: 3 },
    ],
  },
};

export const complete: Evidence = {
  ...actual,
  history: [...past.history, ...actual.history],
  counters: [...past.counters, ...actual.counters],
};

export const snapshot = { ...past.policy, capturedAt: from - minute };
