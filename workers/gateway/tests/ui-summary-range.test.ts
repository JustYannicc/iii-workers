/* oxlint-disable no-non-null-assertion -- the fixture always has a retained day. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { calendarDays } from "../ui/src/pool/summary-model.ts";
import {
  personalRange,
  sinceOption,
  summaryRange,
  zonedDay,
  zonedMidnight,
} from "../ui/src/pool/summary-range.ts";

void test("a range is whole local days ending today, across a DST change", () => {
  const timeZone = "America/New_York";
  const now = Date.parse("2026-11-03T10:00:00Z");
  const range = summaryRange({ kind: "days", days: 7 }, now, timeZone);
  assert.equal(range.from, "2026-10-28T04:00:00.000Z");
  assert.equal(zonedDay(range.from, timeZone), "2026-10-28");
  assert.equal(
    new Date(zonedMidnight("2026-11-02", timeZone)).toISOString(),
    "2026-11-02T05:00:00.000Z"
  );
});

void test("a since-start range begins at the first retained day, capped at 400 days", () => {
  const now = Date.parse("2026-11-14T03:00:00Z");
  assert.equal(sinceOption(null, now), null);
  assert.equal(sinceOption(undefined, now), null);
  const recent = sinceOption("2026-05-03T09:15:00.000Z", now)!;
  assert.equal(recent.bounds.from, "2026-05-03T00:00:00.000Z");
  assert.equal(recent.bounds.bounded, false);
  assert.equal(recent.bounds.days, 196);
  const old = sinceOption("2024-01-02T00:00:00.000Z", now)!;
  assert.equal(old.bounds.bounded, true);
  assert.ok(now - Date.parse(old.bounds.from) <= 400 * 86_400_000);
  assert.equal(zonedDay(old.bounds.from), "2025-10-11");
  assert.equal(old.bounds.days, 400);
});

void test("the member route never receives a since-start range", () => {
  const now = Date.parse("2026-11-14T03:00:00Z");
  const since = sinceOption("2026-05-03T09:15:00.000Z", now)!;
  const week = summaryRange({ kind: "days", days: 7 }, now);
  assert.deepEqual(personalRange(since.choice, since.bounds, now), {
    from: week.from,
    to: week.to,
    days: 7,
  });
  const thirty = summaryRange({ kind: "days", days: 30 }, now);
  assert.deepEqual(personalRange({ kind: "days", days: 30 }, thirty, now), {
    from: thirty.from,
    to: thirty.to,
    days: 30,
  });
});

void test("the calendar follows local days across DST and the 400-day bound", () => {
  const dst = summaryRange(
    { kind: "days", days: 7 },
    Date.parse("2026-11-03T10:00:00Z"),
    "America/New_York"
  );
  assert.deepEqual(calendarDays(dst.from, dst.to, dst.timeZone), [
    "2026-10-28",
    "2026-10-29",
    "2026-10-30",
    "2026-10-31",
    "2026-11-01",
    "2026-11-02",
    "2026-11-03",
  ]);
  const now = Date.parse("2026-11-14T03:00:00Z");
  const old = sinceOption("2024-01-02T00:00:00.000Z", now)!;
  const days = calendarDays(old.bounds.from, old.bounds.to);
  assert.equal(days.length, 400);
  assert.deepEqual([days[0], days.at(-1)], ["2025-10-11", "2026-11-14"]);
});
