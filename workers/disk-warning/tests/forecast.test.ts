import assert from "node:assert/strict";

import { test } from "vitest";

import type { History } from "../src/pressure.ts";
import { day, empty, GiB, measure } from "../src/pressure.ts";

// Follow every half-hour transition, including ticks during a temporary build.
const alerts = (hours: number, freeAt: (hour: number) => number) => {
  const fired: number[] = [];
  let history: History = empty;
  for (let hour = 0; hour <= hours; hour += 0.5) {
    const result = measure(history, (hour * day) / 24, freeAt(hour) * GiB, {
      days: 7,
      urgentGiB: 40,
      warnGiB: 100,
    });
    if (result.alert) {
      fired.push(hour);
    }
    history = {
      baseline: [],
      unreadable: false,
      report: null,
      samples: result.samples,
      forecastActive: result.forecastActive,
      sent: result.alert ? result.level : result.armed,
    };
  }
  return fired;
};

test("completed builds never make a later short build look like daily growth", () => {
  for (const starts of [
    [20, 40],
    [20, 40, 55, 70],
    [4, 18, 28, 35, 52, 64, 75, 87],
  ]) {
    const events = alerts(
      90,
      (hour) => 374 - (starts.includes(Math.floor(hour)) ? 60 : 0)
    );
    assert.deepEqual(events, []);
    assert.deepEqual(
      alerts(90, (hour) => 200 - (starts.includes(Math.floor(hour)) ? 30 : 0)),
      []
    );
  }
  assert.deepEqual(
    alerts(
      72,
      (hour) =>
        374 - Number(Math.floor(hour) === 20) * 7 - Number(hour >= 40) * 60
    ),
    []
  );
});

test("a build yesterday cannot rearm a continuing forecast warning", () => {
  assert.deepEqual(
    alerts(
      72,
      (hour) => 450 - (60 * hour) / 24 - (Math.floor(hour) === 10 ? 80 : 0)
    ),
    [24]
  );
});

test("hard limits see current pressure even during an isolated build", () => {
  assert.deepEqual(
    alerts(55, (hour) => 374 - (Math.floor(hour) === 40 ? 350 : 0)),
    [40]
  );
});

test("a daily build cancels at matching times even while today's build is still running", () => {
  for (const duration of [1, 1.5, 2, 2.5, 3]) {
    const during = (hour: number) => hour % 24 >= 3 && hour % 24 < 3 + duration;
    assert.deepEqual(
      alerts(240, (hour) => 400 - (hour * 10) / 24 - (during(hour) ? 60 : 0)),
      [],
      String(duration)
    );
    assert.deepEqual(
      alerts(144, (hour) => 200 - (hour * 10) / 24 - (during(hour) ? 15 : 0)),
      [],
      String(duration)
    );
  }
});

test("a daily build cannot mask a real week of remaining capacity", () => {
  const hours = alerts(
    96,
    (hour) =>
      450 - (hour * 60) / 24 - (hour % 24 >= 3 && hour % 24 < 5 ? 60 : 0)
  );
  assert.deepEqual(hours, [24]);
});
