import assert from "node:assert/strict";

import { test } from "vitest";

import { nextBoundary } from "../src/calendar.ts";
import {
  addLocalDays,
  enrollmentExposure,
  localMidnight,
  weekStart,
} from "../src/history.ts";
import type { Reading } from "../src/readings.ts";
import { observedReplay } from "../src/replay.ts";
import { forecast } from "../src/runway.ts";
import { minute, provider, sample } from "./planning-data.ts";

test("daily and monthly renewals follow civil dates across both changes of clock", () => {
  const zone = "America/Los_Angeles";
  assert.equal(
    nextBoundary(Date.UTC(2026, 2, 8, 8), "calendar_day", zone),
    Date.UTC(2026, 2, 9, 7)
  );
  assert.equal(
    nextBoundary(Date.UTC(2026, 10, 1, 7), "calendar_day", zone),
    Date.UTC(2026, 10, 2, 8)
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 1), "calendar_month", "UTC"),
    Date.UTC(2028, 2, 1)
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 2), "calendar_month", "UTC"),
    null
  );
  assert.equal(
    nextBoundary(Date.UTC(2028, 1, 1), "calendar_month", "unknown"),
    null
  );
});

const hour = 60 * minute;
const day = 24 * hour;
test.each([
  { zone: "America/Santiago", start: Date.UTC(2026, 8, 6, 4) },
  { zone: "America/Havana", start: Date.UTC(2026, 2, 8, 5) },
])(
  "a short Sunday in $zone begins at its first valid instant",
  ({ zone, start }) => {
    const end = start + 23 * hour;
    assert.equal(weekStart(start + 8 * hour, zone, 0), start);
    assert.equal(addLocalDays(start - day, 1, zone), start);
    assert.equal(addLocalDays(end, -1, zone), start);
    assert.equal(nextBoundary(start - day, "calendar_day", zone), start);
    assert.equal(nextBoundary(start, "calendar_day", zone), end);
    const change = start + hour;
    const timeline = {
      since: start - day,
      intervals: [
        { team: "example", from: start - day, to: change, enrolled: 3 },
        { team: "example", from: change, to: end, enrolled: 5 },
      ],
    };
    const exposure = enrollmentExposure(timeline, start - day, end, zone);
    assert.equal(exposure.enrolled, 5);
    assert.equal(exposure.personDays, 3 + 3 / 23 + 110 / 23);
  }
);

test("a skipped midnight on the first of the month cannot shift later renewals", () => {
  const zone = "America/Havana";
  const start = Date.UTC(2012, 3, 1, 5);
  assert.equal(
    nextBoundary(Date.UTC(2012, 2, 1, 5), "calendar_month", zone),
    start
  );
  assert.equal(
    nextBoundary(start, "calendar_month", zone),
    Date.UTC(2012, 4, 1, 4)
  );
  assert.equal(nextBoundary(start + 1, "calendar_month", zone), null);
  assert.equal(nextBoundary(start + hour, "calendar_day", zone), null);
});

test("the first instant can fall partway through a skipped hour", () => {
  const zone = "America/Toronto";
  const start = Date.UTC(1919, 2, 31, 4, 30);
  assert.equal(localMidnight(1919, 3, 31, zone), start);
  assert.equal(
    nextBoundary(start, "calendar_day", zone),
    Date.UTC(1919, 3, 1, 4)
  );
  assert.equal(nextBoundary(start + 30 * minute, "calendar_day", zone), null);
});

test("a repeated midnight renews only once", () => {
  const zone = "America/Havana";
  const first = Date.UTC(2026, 10, 1, 4);
  assert.equal(localMidnight(2026, 11, 1, zone), first);
  assert.equal(weekStart(first + hour, zone, 0), first);
  assert.equal(nextBoundary(first, "calendar_day", zone), first + 25 * hour);
  assert.equal(
    nextBoundary(first, "calendar_month", zone),
    Date.UTC(2026, 11, 1, 5)
  );
  for (const cadence of ["calendar_day", "calendar_month"] as const) {
    assert.equal(nextBoundary(first + hour, cadence, zone), null);
  }
});

test("an absent date or an invalid zone supplies no renewal", () => {
  const before = Date.UTC(2011, 11, 29, 10);
  const zone = "Pacific/Apia";
  assert.throws(() => localMidnight(2011, 12, 30, zone), RangeError);
  assert.throws(() => addLocalDays(before, 1, zone), RangeError);
  assert.equal(nextBoundary(before, "calendar_day", zone), null);
  assert.throws(() => localMidnight(2026, 1, 1, "unknown"), RangeError);
  for (const invalid of [undefined, "", "unknown"]) {
    assert.equal(
      nextBoundary(Date.UTC(2026, 0, 1), "calendar_day", invalid),
      null
    );
  }
});

test("history keeps Intl zone names and renewals keep their offset syntax", () => {
  const start = Date.UTC(2026, 0, 1);
  assert.equal(localMidnight(2026, 1, 1, "+05"), start - 5 * hour);
  assert.equal(nextBoundary(start - 5 * hour, "calendar_day", "+05"), null);
  assert.throws(() => localMidnight(2026, 1, 1, "GMT+03:00"), RangeError);
  assert.equal(
    nextBoundary(start - 3 * hour, "calendar_day", "GMT+03:00"),
    start - 3 * hour + day
  );
});

const reset = Date.UTC(2026, 8, 6, 4);
const reading = (at: number, resetAt: number, remaining: number): Reading => ({
  at,
  routes: sample(at, 0, 0).routes.map((route) => ({
    ...route,
    windows: route.windows.slice(0, 1).map((w) => ({
      ...w,
      cadence: "calendar_day",
      timeZone: "America/Santiago",
      resetAt,
      periodMs: resetAt === reset ? day : resetAt - reset,
      limit: 1400,
      remaining,
    })),
  })),
});

test("replay accepts the short day and rejects an hour-late refill", () => {
  const last = reading(reset - minute, reset, 1);
  const replay = (hours: number) =>
    observedReplay(
      [last, reading(reset, reset + hours * hour, 1399)],
      provider,
      () => 3
    );
  assert.equal(replay(23), true);
  assert.equal(replay(24), false);
});

test("the forecast refills before the short day's balance runs out", () => {
  const now = reset - minute;
  const history = Array.from({ length: 61 }, (_, i) =>
    reading(now - (60 - i) * minute, reset, 61 - i)
  );
  const status = forecast(provider, history, now);
  assert.equal(status.nextResetAt, reset + 47 * hour);
  assert.equal(status.exhaustionAt, reset + 23 * hour + 1400 * minute);
});
