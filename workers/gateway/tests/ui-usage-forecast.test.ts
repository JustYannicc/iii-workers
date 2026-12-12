/* oxlint-disable consistent-function-scoping, no-non-null-assertion -- keep typed forecast fixtures beside their tests. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { addUsageDays, usageDayStart } from "../ui/src/pool/usage-calendar.ts";
import { usageForecast } from "../ui/src/pool/usage-forecast.ts";

const first = "2026-09-14";
const today = "2026-11-09";
const now = "2026-11-09T11:00:00Z";
const history = (
  weeks: readonly number[],
  weekdayWeights = [1, 1, 1, 1, 1, 1, 1]
) =>
  weeks.flatMap((total, week) =>
    weekdayWeights.map((share, day) => ({
      day: addUsageDays(first, week * 7 + day),
      value:
        (total * share) / weekdayWeights.reduce((sum, value) => sum + value, 0),
      requests: 500,
    }))
  );

void test("four full UTC weeks supply the median and weekday shape; the partial week never trains", () => {
  const days = [
    ...history([70, 70, 70, 70, 140, 210, 280, 350], [1, 1, 1, 1, 1, 3, 2]),
    { day: today, value: 1000, requests: 500 },
  ];
  const forecast = usageForecast({ timeZone: "UTC", days, calculatedAt: now });
  assert.equal(forecast.status, "available");
  if (forecast.status !== "available") {
    return;
  }
  assert.equal(forecast.nextWeek.median, 245);
  assert.equal(forecast.comparableWeeks, 8);
  assert.equal(forecast.trainingWeeks.length, 4);
  assert.equal(
    forecast.daily.find((day) => day.day === "2026-11-21")?.median,
    73.5
  );
  assert.ok(forecast.thisWeek.median! >= 1000);
  assert.equal(forecast.daily[0]?.day, today);
  assert.equal(forecast.month.through, "2026-12-01");
});

void test("back-tests use the same four-week median with only earlier weeks, and ranges use actual misses", () => {
  const forecast = usageForecast({
    timeZone: "UTC",
    days: history([70, 70, 70, 70, 140, 140, 140, 140]),
    calculatedAt: now,
  });
  assert.equal(forecast.status, "available");
  if (forecast.status !== "available") {
    return;
  }
  assert.deepEqual(
    forecast.misses.map((miss) => miss.predicted),
    [70, 70, 105, 140]
  );
  assert.deepEqual(
    forecast.misses.map((miss) => miss.error),
    [70, 70, 35, 0]
  );
  assert.ok(Math.abs(forecast.nextWeek.low! - 70) < 1e-9);
  assert.ok(Math.abs(forecast.nextWeek.high! - 210) < 1e-9);
  assert.equal(forecast.confidence, "Low");
  assert.equal(forecast.interval, 0.8);
});

void test("unknown days break a week; missing days are never silently filled with zero", () => {
  const days = history([70, 70, 70, 70]);
  days.splice(4, 1);
  const result = usageForecast({
    timeZone: "UTC",
    days,
    calculatedAt: "2026-10-12T10:00:00Z",
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "insufficient-history");
});

void test("four observed weeks can produce a Low forecast without inventing an 80% interval", () => {
  const result = usageForecast({
    timeZone: "UTC",
    days: history([70, 70, 70, 70]),
    calculatedAt: "2026-10-12T10:00:00Z",
  });
  assert.equal(result.status, "available");
  if (result.status !== "available") {
    return;
  }
  assert.equal(result.confidence, "Low");
  assert.equal(result.nextWeek.low, null);
  assert.equal(result.nextWeek.high, null);
  assert.equal(result.misses.length, 0);
});

void test("sparse history and invalid or duplicate observations withhold a forecast", () => {
  const days = history([70, 70, 70, 70, 70, 70, 70, 70]);
  const reason = (value: ReturnType<typeof usageForecast>) =>
    value.status === "unavailable" ? value.reason : null;
  assert.equal(
    reason(
      usageForecast({
        timeZone: "UTC",
        days: days.map((day) => ({ ...day, requests: 1 })),
        calculatedAt: now,
      })
    ),
    "insufficient-use"
  );
  assert.equal(
    reason(
      usageForecast({
        timeZone: "UTC",
        days: [...days, days[0]!],
        calculatedAt: now,
      })
    ),
    "invalid-input"
  );
  assert.equal(
    reason(
      usageForecast({
        timeZone: "UTC",
        days: days.map((day) => ({ ...day, value: Infinity })),
        calculatedAt: now,
      })
    ),
    "invalid-input"
  );
});

void test("future observations cannot train or alter a forecast", () => {
  const days = history([70, 70, 70, 70, 70, 70, 70, 70]);
  assert.deepEqual(
    usageForecast({
      timeZone: "UTC",
      days: [...days, { day: "2026-11-30", value: 1e12, requests: 9000 }],
      calculatedAt: now,
    }),
    usageForecast({ timeZone: "UTC", days, calculatedAt: now })
  );
});

void test("New York day boundaries retain the spring and autumn DST day lengths", () => {
  const timeZone = "America/New_York";
  assert.equal(
    usageDayStart("2026-03-08", timeZone),
    Date.parse("2026-03-08T05:00:00Z")
  );
  assert.equal(
    usageDayStart("2026-03-09", timeZone) -
      usageDayStart("2026-03-08", timeZone),
    23 * 3_600_000
  );
  assert.equal(
    usageDayStart("2026-11-02", timeZone) -
      usageDayStart("2026-11-01", timeZone),
    25 * 3_600_000
  );
  assert.equal(addUsageDays("2026-03-29", 1), "2026-03-30");
});

void test("five full weeks still explain a recent week with missing and unknown days", () => {
  const days = history([70, 70, 70, 70, 70, 70])
    .filter((entry) => entry.day !== "2026-10-13")
    .map((entry) =>
      entry.day === "2026-10-14" ? { ...entry, value: null } : entry
    );
  const result = usageForecast({
    timeZone: "UTC",
    days,
    calculatedAt: "2026-10-26T01:00:00Z",
  });
  assert.equal(result.status, "unavailable");
  if (result.status !== "unavailable") {
    return;
  }
  assert.equal(result.reason, "insufficient-history");
  assert.equal(result.comparableWeeks, 5);
  assert.deepEqual(result.historyGaps, [
    {
      week: "2026-10-12",
      missingDays: ["2026-10-13"],
      unknownDays: ["2026-10-14"],
    },
  ]);
});
