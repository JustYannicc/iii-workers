import assert from "node:assert/strict";

import { test } from "vitest";

import { week } from "../src/claude-inventory.ts";
import { gaugeSpeed } from "../src/gauge-speed.ts";
import type { Reading } from "../src/readings.ts";
import { minute, route, sample, start } from "./claude-data.ts";

const now = start + 5 * week + 45 * minute;
const roster = {
  since: start,
  intervals: [{ team: "all", from: start, to: null, enrolled: 4 }],
};
const reading = (at: number, used: number, origin = start) => ({
  at,
  regular: true,
  routes: ["opus", "sonnet"].map((model) =>
    route(at, [used, 0, used], "a", model, origin)
  ),
});
const baseline = (weeks = 5, rate = 20) =>
  Array.from({ length: weeks }, (_, i) =>
    Array.from({ length: 31 }, (__, j) =>
      reading(now - (weeks - i) * week + (j - 30) * minute, j * rate)
    )
  ).flat();
const live = (values: number[]) =>
  values.map((used, i) => reading(now + (i - 5) * minute, used));
const fast = live([0, 60, 120, 180, 240, 300]);
const speed = (rows: readonly Reading[]) =>
  gaugeSpeed(rows, roster, "UTC")?.("claude");

test("three comparable weeks suffice, with both models on the same counters", () => {
  const history = [...baseline(3), ...fast];
  assert.equal(speed(history), 3);
  const packed = [...baseline(3), ...fast].map(({ at, routes }) =>
    sample(at, routes)
  );
  assert.equal(speed(packed), 3);
  const resetWeek = baseline(3).map((row, i) =>
    i < 31 ? reading(row.at, 20 * i, now - 3 * week - 15 * minute) : row
  );
  assert.equal(speed([...resetWeek, ...fast]), undefined);
  assert.equal(speed([...baseline(2), ...fast]), undefined);
  assert.equal(speed(fast), undefined);
  assert.equal(speed([...baseline(4, 0), ...fast]), undefined);
  assert.equal(
    gaugeSpeed(
      history,
      {
        ...roster,
        intervals: [{ team: "all", from: start, to: null, enrolled: 2 }],
      },
      "UTC"
    ),
    undefined
  );
  assert.equal(
    gaugeSpeed(
      history,
      {
        ...roster,
        intervals: [
          { team: "all", from: start, to: start + 3 * week, enrolled: 2 },
          { team: "all", from: start + 3 * week, to: null, enrolled: 4 },
        ],
      },
      "UTC"
    )?.("claude"),
    undefined
  );
});

const weeks = (short: boolean, common: number, model: number) =>
  [...baseline(3), ...fast].map(({ at }, i) => {
    const current = at >= now - 5 * minute;
    const n = current ? (at - now) / minute + 5 : i % 31;
    const used = n * (current ? common : 20);
    const other = n * (current ? model : 20);
    const account = route(at, [used, used, other, other, 0, 0, other]);
    const windows = short ? account.windows : account.windows.slice(1);
    return sample(at, [{ ...account, windows }]);
  });

test("Claude speed uses a weekly counter when the checked plan has no session limit", () => {
  const history = [...baseline(3), ...fast].map((row) =>
    sample(
      row.at,
      row.routes.map((entry) => {
        const sessionWindow = entry.windows.find(
          (window) => window.claudeWindow === "five_hour"
        );
        const used = sessionWindow ? 10_000 - sessionWindow.remaining : 0;
        return {
          ...entry,
          windows: entry.windows
            .filter((window) => window.claudeWindow !== "five_hour")
            .map((window) =>
              window.claudeWindow === "seven_day"
                ? { ...window, remaining: 10_000 - used }
                : window
            ),
        };
      })
    )
  );
  assert.equal(speed(history), 3);

  const missingWeek = history.map((row) =>
    sample(
      row.at,
      row.routes.map((entry) => ({
        ...entry,
        windows: entry.windows.filter(
          (window) => window.claudeWindow !== "seven_day"
        ),
      }))
    )
  );
  assert.equal(speed(missingWeek), undefined);
});

test("model-specific weeks neither trigger nor mask a surge on common counters", () => {
  for (const short of [true, false]) {
    assert.equal(speed(weeks(short, 20, 100)), undefined);
    assert.equal(speed(weeks(short, 60, 0)), 3);
  }
});

test("a gap, a moved reset or a stale counter cannot manufacture a burst", () => {
  const history: readonly Reading[] = [...baseline(), ...fast];
  const change = (row: Reading) => speed(history.with(history.length - 3, row));
  assert.equal(speed(history.toSpliced(-3, 1)), undefined);
  assert.equal(
    change(reading(now - 2 * minute, 120, start + minute)),
    undefined
  );
  assert.equal(
    change({ ...reading(now - 5 * minute, 120), at: now - 2 * minute }),
    undefined
  );
  assert.equal(
    change({ ...reading(now - 2 * minute, 120), regular: false }),
    undefined
  );
  assert.equal(change(reading(now - 2 * minute, 80)), undefined);
  assert.equal(
    speed(
      history.toSpliced(-1, 0, { at: now - 500, regular: false, routes: [] })
    ),
    3
  );
});

test("a spike, sparse use and ordinary variation stay quiet, a sustained rise registers", () => {
  const previous = baseline();
  for (const values of [
    [0, 20, 40, 600, 620, 640],
    [0, 0, 500, 500, 500, 1000],
    [0, 18, 43, 65, 82, 105],
    [0, 10, 30, 60, 100, 150],
  ]) {
    assert.equal(speed([...previous, ...live(values)]), undefined);
  }
  assert.equal(speed([...previous, ...live([0, 40, 90, 150, 220, 300])]), 2);
  const busyWeek = [...baseline(3).slice(0, 62), ...baseline(1, 55)];
  assert.equal(speed([...busyWeek, ...fast]), undefined);
});

test.each([1, 100, 200, 500])(
  "five-week replay at %i basis points per step",
  (step) => {
    let falseAlarms = 0;
    let detections = 0;
    let latest = 0;
    let recovery = 0;
    for (let phase = 0; phase < 100; phase += 1) {
      const rounded = (value: number) =>
        step * Math.floor(value / step + phase / 100);
      const past = baseline().map(({ at }, i) =>
        reading(at, rounded(20 * (i % 31)))
      );
      const replay = (end: number, spike: boolean) => {
        const values = Array.from({ length: 6 }, (_, i) => {
          const n = end + i - 5;
          const burst = 60 * Math.min(10, Math.max(0, n));
          const one = n > 0 ? 1000 : 0;
          return rounded(20 * (10 + n) + (spike ? one : burst));
        });
        return speed([...past, ...live(values)]);
      };
      let first = 0;
      for (let i = -5; i <= 15; i += 1) {
        if (i >= 0 && i <= 5 && replay(i, true) !== undefined) {
          falseAlarms += 1;
        }
        if (replay(i, false) !== undefined) {
          if (i <= 0) {
            falseAlarms += 1;
          } else if (!first) {
            first = i;
            detections += 1;
            latest = Math.max(latest, i);
          }
          recovery = Math.max(recovery, i - 9);
        }
      }
    }
    assert.equal(falseAlarms, 0);
    assert.equal(detections, step <= 100 ? 100 : 0);
    assert.ok(latest <= 3);
    assert.ok(recovery <= 4);
  }
);

const clockless = (rows: ReturnType<typeof live>, through: number) =>
  rows.map((row, i) =>
    sample(
      row.at,
      row.routes.map((r) => ({
        ...r,
        windows: r.windows.map((w) =>
          i <= through ? { ...w, resetAt: null } : w
        ),
      }))
    )
  );

test("the first reported reset preserves the observed rate without adding a draw", () => {
  for (const last of [0, 2, 5]) {
    assert.equal(speed([...baseline(3), ...clockless(fast, last)]), 3);
    assert.equal(
      speed([...baseline(3), ...clockless(live([0, 0, 0, 0, 0, 0]), last)]),
      undefined
    );
  }
});

test("a newly reported cycle must cover every undated draw in the speed comparison", () => {
  const delayed = fast.map(({ at }, i) =>
    reading(at, 5000 + 60 * i, now - 4 * minute)
  );
  assert.equal(speed([...baseline(3), ...clockless(delayed, 2)]), undefined);
  const idle = fast.map(({ at }, i) => reading(at, 60 * i, now - 4 * minute));
  assert.equal(speed([...baseline(3), ...clockless(idle, 2)]), 3);
});
