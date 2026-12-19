import assert from "node:assert/strict";

import { test } from "vitest";

import { predictWeek } from "../src/calibration.ts";
import { historyFor } from "./boundary-data.ts";
import { from, minute, provider, start } from "./planning-data.ts";

test.each([
  [true, 66, 66, 10, 1, 1],
  [false, 66, 66, 10, 1, 1],
  [false, 67, 66, 10, 0, 0],
  [false, 67, 66, 10, 3, 3],
  [true, 70, 30, 10, 36, 0],
  [true, 70, 30, 10, 37, 1],
  [false, 66, 66, 721, 1, 0],
  [false, 0, 66, 721, 67, 1],
  [false, 0, 66, 726, 67, 0],
] as const)(
  "held usage counts only new shortfall (aligned %s, before %i + %i, minute %i, debit %i)",
  (aligned, a, b, time, debit, gap) => {
    const prior = historyFor(
      start,
      2,
      [
        [20_150, Math.min(a, 66), b],
        [20_151, Math.max(0, a - 66), 0],
      ],
      720,
      false,
      aligned
    );
    const forecast = predictWeek(prior, provider, from, {
      ...prior.policy,
      capturedAt: from - minute,
    });
    assert.ok(forecast);
    const actual = historyFor(
      from,
      1,
      [
        [-10, a, b],
        [time, 0, Math.min(debit, 34)],
        [time + 1, Math.max(0, debit - 34), 0],
      ],
      720,
      false,
      aligned
    );
    assert.equal(forecast.compare(actual)?.actualPeakGap, gap);
  }
);

test("a held week counts spend erased by successive daily refills", () => {
  const prior = historyFor(start, 2, [], 0, false, true);
  const forecast = predictWeek(prior, provider, from, {
    ...prior.policy,
    capturedAt: from - minute,
  });
  assert.ok(forecast);
  const actual = historyFor(
    from,
    1,
    [
      [1430, 66, 66],
      [1440, 6, 0],
      [2870, 64, 64],
      [2880, 6, 0],
    ],
    0,
    false,
    true
  );
  const history = actual.history.map((row) => {
    const m = (row.at - from) / minute;
    if (m < 1440 || m >= 4320) {
      return row;
    }
    return {
      ...row,
      routes: row.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) =>
          w.bucket === "a" ? { ...w, remaining: w.remaining + 4 } : w
        ),
      })),
    };
  });
  const counters = actual.counters.map((c) =>
    [1425, 2865].includes((c.bucket - from) / minute)
      ? { ...c, requests: c.requests + 1 }
      : c
  );
  const held = { ...actual, history, counters };
  assert.equal(forecast.compare(held)?.actualPeakGap, 4);
  const busy = history.map((r) =>
    r.at === from + 2879 * minute
      ? {
          ...r,
          routes: r.routes.map((route) => ({
            ...route,
            streams: route.maxStreams,
          })),
        }
      : r
  );
  assert.equal(forecast.compare({ ...held, history: busy }), undefined);
});
