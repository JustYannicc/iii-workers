import assert from "node:assert/strict";

import { test } from "vitest";

import {
  addLocalDays,
  aggregateHistory,
  enrollmentExposure,
  localHour,
  localMidnight,
  weekStart,
} from "../src/history.ts";
import type {
  EnrollmentTimeline,
  OperationalBucket,
  ProviderTerms,
} from "../src/history.ts";
import { growthBreach } from "../src/projection.ts";
import type { Reading, RouteReading } from "../src/readings.ts";

const MINUTE = 60_000;
const WEEK = 7 * 24 * 60 * MINUTE;

const historyRoute = (
  at: number,
  from: number,
  resetAt: number
): RouteReading => {
  const elapsed = at - from;
  const sessionPeriod = 5 * 60 * MINUTE;
  const sessionElapsed = elapsed % sessionPeriod;
  return {
    provider: "synthetic-provider",
    account: "opaque-account",
    model: "synthetic-model",
    connected: true,
    healthy: true,
    observedAt: at,
    maxStreams: 3,
    streams: 0,
    billing: "quota",
    windows: [
      {
        bucket: "weekly",
        unit: "tokens",
        kind: "quota",
        limit: 20_000,
        remaining: 20_000 - Math.floor(elapsed / MINUTE),
        periodMs: WEEK,
        resetAt,
        observedAt: at,
        reserved: 0,
        shared: false,
      },
      {
        bucket: "session",
        unit: "tokens",
        kind: "quota",
        limit: 5000,
        remaining: 5000 - Math.floor(sessionElapsed / MINUTE) * 10,
        periodMs: sessionPeriod,
        resetAt: at - sessionElapsed + sessionPeriod,
        observedAt: at,
        reserved: 0,
        shared: false,
      },
    ],
  };
};

const makeHistoryFixture = () => {
  const now = Date.parse("2026-04-07T12:00:00.000Z");
  const to = weekStart(now, "UTC", 1);
  const from = to - WEEK;
  const readings: Reading[] = [];
  for (let at = from; at < to; at += MINUTE) {
    readings.push({ at, routes: [historyRoute(at, from, to)] });
  }
  const operations: OperationalBucket[] = [];
  for (let bucket = from; bucket < to; bucket += 15 * MINUTE) {
    operations.push({
      bucket,
      provider: "",
      requests: 0,
      failures: 0,
      blocked: 0,
      throttles: 0,
    });
  }
  const enrollment: EnrollmentTimeline = {
    since: from,
    intervals: [
      { team: "alpha", from, to, enrolled: 2 },
      { team: "alpha", from: to, to: null, enrolled: 3 },
    ],
  };
  const provider: ProviderTerms = {
    provider: "synthetic-provider",
    monthlyUsdPerAccount: 25,
    fixedMonthlyUsd: 0,
    priceAsOf: now,
    unit: "tokens",
    weeklyCapacityPerAccount: 20_000,
  };
  const input = {
    now,
    readings,
    enrollment,
    operations,
    providers: [provider],
    periodCount: 1,
  };
  return { from, to, input, operations, provider, readings };
};

const withStaleHistoricalWindow = (
  readings: readonly Reading[]
): readonly Reading[] =>
  readings.map((reading, index) => {
    if (index !== 100) {
      return reading;
    }
    const [route] = reading.routes;
    if (!route) {
      return reading;
    }
    return {
      ...reading,
      routes: [
        {
          ...route,
          windows: route.windows.map((window) => ({
            ...window,
            observedAt: reading.at - 3 * MINUTE,
          })),
        },
      ],
    };
  });

test("local weeks follow calendar midnights through European daylight changes", () => {
  const springSunday = localMidnight(2026, 3, 29, "Europe/Berlin");
  const springMonday = localMidnight(2026, 3, 30, "Europe/Berlin");
  assert.equal(
    new Date(springSunday).toISOString(),
    "2026-03-28T23:00:00.000Z"
  );
  assert.equal(springMonday - springSunday, 23 * 60 * MINUTE);

  const springWeek = weekStart(
    Date.parse("2026-03-26T12:00:00.000Z"),
    "Europe/Berlin"
  );
  assert.equal(
    addLocalDays(springWeek, 7, "Europe/Berlin") - springWeek,
    167 * 60 * MINUTE
  );

  const autumnWeek = weekStart(
    Date.parse("2026-10-22T12:00:00.000Z"),
    "Europe/Berlin"
  );
  assert.equal(
    addLocalDays(autumnWeek, 7, "Europe/Berlin") - autumnWeek,
    169 * 60 * MINUTE
  );
  const firstTwoThirty = localHour(
    Date.parse("2026-10-25T00:30:00.000Z"),
    "Europe/Berlin"
  );
  const secondTwoThirty = localHour(
    Date.parse("2026-10-25T01:30:00.000Z"),
    "Europe/Berlin"
  );
  assert.match(firstTwoThirty, /T02:00\+02:00$/u);
  assert.match(secondTwoThirty, /T02:00\+01:00$/u);
  assert.notEqual(firstTwoThirty, secondTwoThirty);
});

test("enrollment exposure counts people by local day across DST and roster changes", () => {
  const from = localMidnight(2026, 3, 23, "Europe/Berlin");
  const change = localMidnight(2026, 3, 27, "Europe/Berlin");
  const to = addLocalDays(from, 7, "Europe/Berlin");
  const timeline: EnrollmentTimeline = {
    since: from,
    intervals: [
      { team: "alpha", from, to: change, enrolled: 2 },
      { team: "alpha", from: change, to, enrolled: 4 },
    ],
  };

  const exposure = enrollmentExposure(timeline, from, to, "Europe/Berlin");
  assert.equal(exposure.covered, true);
  assert.equal(exposure.personDays, 20);
  assert.equal(exposure.enrolled, 4);
});

test("history uses quota decreases, reset windows and sealed buckets", () => {
  const { input, provider } = makeHistoryFixture();
  const result = aggregateHistory(input);
  const [period] = result.periods;
  const providerPeriod = period?.providers[provider.provider];
  assert.equal(result.currentEnrolled, 3);
  assert.equal(period?.complete, true);
  assert.equal(period?.personDays, 14);
  assert.equal(period?.personWeeks, 2);
  assert.equal(providerPeriod?.complete, true);
  assert.equal(providerPeriod?.enrolled, 2);
  assert.ok(providerPeriod !== undefined && providerPeriod.burn > 10_000);
  assert.ok(providerPeriod?.peaks.some((peak) => peak.window === "session"));
  assert.equal(providerPeriod?.blockedWorkUnquantified, false);
  assert.equal(providerPeriod?.unknownLimit, false);
  const [providerProjection] = result.providers;
  const [projectionPeriod] = providerProjection?.periods ?? [];
  assert.equal(providerProjection?.periods.length, 1);
  assert.equal(projectionPeriod?.complete, true);
  assert.equal(projectionPeriod?.personWeeks, 2);
});

test("first use keeps an idle Claude week complete and counts only the observed draw", () => {
  const { input, provider, to } = makeHistoryFixture();
  const first = 90;
  const period = (idle: boolean, prior = 10_000, reset = to) =>
    aggregateHistory({
      ...input,
      providers: [
        {
          ...provider,
          provider: "claude",
          unit: "basis_points",
          weeklyCapacityPerAccount: 10_000,
        },
      ],
      readings: input.readings.map((reading, index) => ({
        ...reading,
        routes: reading.routes.map((r) => ({
          ...r,
          provider: "claude",
          windows: r.windows.slice(0, 1).map((w) => ({
            ...w,
            cadence: "fixed" as const,
            unit: "basis_points",
            limit: 10_000,
            remaining: index < first ? prior : 9700,
            resetAt: idle && index < first ? null : reset,
          })),
        })),
      })),
    }).periods[0]?.providers.claude;
  const result = period(true);
  assert.equal(result?.complete, true);
  assert.equal(result?.resetsAmbiguous, false);
  assert.equal(result?.burn, 300);
  assert.equal(result.burn, period(false)?.burn);
  const startsAtFirst = to + first * MINUTE;
  assert.equal(period(true, 10_000, startsAtFirst)?.burn, 300);
  assert.equal(period(true, 9800, startsAtFirst)?.resetsAmbiguous, true);
});

test("each reserve check uses the inventory before its own week boundary", () => {
  const now = Date.parse("2026-04-06T00:00:00.000Z");
  const from = now - 2 * WEEK;
  const step = 15 * MINUTE;
  const provider = "synthetic-provider";
  const operations: OperationalBucket[] = [];
  for (let bucket = from; bucket < now; bucket += step) {
    operations.push({
      bucket,
      provider: "",
      requests: 0,
      failures: 0,
      blocked: 0,
      throttles: 0,
    });
  }
  // The active account uses 10,065 units per week. With a 20% reserve,
  // one account offers 9,600 units and two offer 19,200.
  for (const [first, second, today, misses] of [
    [1, 1, 2, 2],
    [2, 2, 1, 0],
    [1, 2, 1, 1],
  ] as const) {
    const readings: Reading[] = [];
    for (let at = from; at <= now; at += step) {
      const start = at - ((at - from) % WEEK);
      const route = historyRoute(at, start, start + WEEK);
      const [weekly] = route.windows;
      assert.ok(weekly);
      const past = start === from ? first : second;
      const count = at === now ? today : past;
      readings.push({
        at,
        routes: Array.from({ length: count }, (_, index) => ({
          ...route,
          account: String(index),
          windows: [
            {
              ...weekly,
              bucket: String(index),
              limit: 12_000,
              remaining: 12_000 - (index === 0 ? (at - start) / MINUTE : 0),
            },
          ],
        })),
      });
    }
    const result = aggregateHistory({
      now,
      readings,
      operations,
      periodCount: 2,
      maxSampleGapMs: step,
      enrollment: {
        since: from,
        intervals: [{ team: "alpha", from, to: null, enrolled: 5 }],
      },
      providers: [
        {
          provider,
          priceAsOf: now,
          monthlyUsdPerAccount: 25,
          fixedMonthlyUsd: 0,
        },
      ],
    });
    const [row] = result.providers;
    assert.ok(row);
    assert.equal(row.healthy, today);
    assert.deepEqual(
      row.periods.map((week) => week.healthy),
      [first, second]
    );
    assert.deepEqual(
      row.periods.map((week) => week.burn),
      [10_065, 10_065]
    );
    const assessment = growthBreach(
      {
        asOf: now,
        enrolled: result.currentEnrolled,
        teamSizes: [],
        providers: result.providers,
        reserve: 0.2,
        otherMonthlyUsd: 0,
      },
      provider,
      (request) => {
        assert.equal(request.accountCount, today);
        return { feasible: true, weeklyGap: 0, peakGap: 0, bindingAt: null };
      }
    );
    assert.ok(assessment);
    assert.equal(assessment.missedReservePeriods, misses);
    assert.equal(assessment.breach, misses === 2);
  }
});

test("leading periods before enrollment start are omitted", () => {
  const { input, from } = makeHistoryFixture();
  const lateRoster = aggregateHistory({
    ...input,
    enrollment: {
      since: from + MINUTE,
      intervals: [
        { team: "alpha", from: from + MINUTE, to: null, enrolled: 3 },
      ],
    },
  });
  const [lateProvider] = lateRoster.providers;
  assert.equal(lateProvider?.periods.length, 0);
});

test("missing seals keep a completed week in learning", () => {
  const { input, operations, provider } = makeHistoryFixture();
  const missingSeal = aggregateHistory({
    ...input,
    operations: operations.slice(1),
  });
  const [missingPeriod] = missingSeal.periods;
  assert.equal(missingPeriod?.complete, false);
  assert.equal(
    missingPeriod?.providers[provider.provider]?.blockedWorkUnquantified,
    true
  );
});

test("a stale historical quota window invalidates the period", () => {
  const { input, readings } = makeHistoryFixture();
  const staleWindow = aggregateHistory({
    ...input,
    readings: withStaleHistoricalWindow(readings),
  });
  assert.equal(staleWindow.periods[0]?.complete, false);
});

test("future window observations and prices are withheld", () => {
  const now = Date.parse("2026-04-07T12:00:00.000Z");
  const route: RouteReading = {
    provider: "synthetic-provider",
    account: "opaque-account",
    model: "synthetic-model",
    connected: true,
    healthy: true,
    observedAt: now,
    maxStreams: 2,
    streams: 0,
    billing: "quota",
    windows: [
      {
        bucket: "weekly",
        unit: "tokens",
        kind: "quota",
        limit: 1000,
        remaining: 900,
        periodMs: WEEK,
        resetAt: now + WEEK,
        observedAt: now + 1,
        reserved: 0,
        shared: false,
      },
    ],
  };
  const result = aggregateHistory({
    now,
    readings: [{ at: now, routes: [route] }],
    enrollment: {
      since: now,
      intervals: [{ team: "alpha", from: now, to: null, enrolled: 1 }],
    },
    operations: [],
    providers: [
      {
        provider: route.provider,
        monthlyUsdPerAccount: 10,
        fixedMonthlyUsd: 0,
        priceAsOf: now + 1,
        unit: "tokens",
        weeklyCapacityPerAccount: 1000,
      },
    ],
    periodCount: 1,
  });
  assert.equal(result.providers[0]?.stale, true);
  assert.equal(result.providers[0]?.monthlyUsdPerAccount, null);
  assert.equal(result.providers[0]?.fixedMonthlyUsd, null);
});

test("a retired slot disappears from current inventory on the next sample", () => {
  const { input, readings } = makeHistoryFixture();
  const result = aggregateHistory({
    ...input,
    readings: [...readings, { at: input.now, routes: [] }],
  });
  assert.equal(result.providers[0]?.paid, 0);
  assert.equal(result.providers[0]?.stale, true);
});

test("a shared project contributes one spend series across keys, with no weekly quota", () => {
  const { input, from, to } = makeHistoryFixture();
  const readings = input.readings.map(({ at }) => ({
    at,
    routes: ["one", "two"].map((account): RouteReading => ({
      ...historyRoute(at, from, to),
      billing: "metered",
      account,
      windows: [
        {
          kind: "spend",
          shared: true,
          unit: "micros",
          bucket: "project",
          limit: 100_000,
          remaining: 100_000 - (at - from) / MINUTE,
          observedAt: at,
          periodMs: 4 * WEEK,
          resetAt: from + 4 * WEEK,
          reserved: 0,
          cadence: "fixed",
        },
      ],
    })),
  }));
  const [row] = aggregateHistory({ ...input, readings }).providers;
  assert.equal(row?.metered, true);
  assert.equal(row?.sharedCapacity, true);
  assert.equal(row?.weeklyCapacityPerAccount, null);
  assert.equal(row?.periods[0]?.burn, 10_079);
  assert.equal(row?.unknownLimit, false);
});

test("a replaced weekly bucket no longer supplies capacity", () => {
  const { input, from, to } = makeHistoryFixture();
  for (const shared of [true, false]) {
    const readings = [from, from + MINUTE].map((at) => {
      const route = historyRoute(at, from, to);
      const [window] = route.windows;
      assert.ok(window);
      const current = at !== from;
      const bucket = current ? "current" : "retired";
      const limit = current ? 100 : 1000;
      return {
        at,
        routes: [
          {
            ...route,
            account: bucket,
            windows: [{ ...window, bucket, shared, limit, remaining: limit }],
          },
        ],
      };
    });
    const [row] = aggregateHistory({
      ...input,
      readings,
      providers: [],
    }).providers;
    assert.equal(row?.paid, 1);
    assert.equal(row?.weeklyCapacityPerAccount, 100);
  }
});

test("gauges use three complete weeks after a missing seal without skipping a later gap", () => {
  const { input, to, operations } = makeHistoryFixture();
  const weeks = [4, 3, 2, 1].map((back) => to - back * WEEK);
  const since = to - 4 * WEEK;
  const history = {
    ...input,
    periodCount: 4,
    enrollment: {
      since,
      intervals: [{ team: "alpha", from: since, to: null, enrolled: 5 }],
    },
    readings: weeks.flatMap((from) =>
      input.readings.map(({ at }) => {
        const time = from + at - (to - WEEK);
        return { at: time, routes: [historyRoute(time, from, from + WEEK)] };
      })
    ),
    operations: weeks
      .flatMap((from) =>
        operations.map((row) => ({
          ...row,
          bucket: from + row.bucket - (to - WEEK),
        }))
      )
      .slice(1),
  };
  const [forecast] = aggregateHistory(history).providers;
  assert.equal(forecast?.periods.length, 4);
  assert.equal(forecast?.blockedWorkUnquantified, true);
  const [limited] = aggregateHistory({
    ...history,
    sinceLastGap: true,
  }).providers;
  assert.equal(limited?.periods.length, 3);
  assert.equal(limited?.blockedWorkUnquantified, false);
  const [retired] = aggregateHistory({
    ...history,
    sinceLastGap: true,
    readings: history.readings.map((row) =>
      row.at >= since + WEEK
        ? row
        : {
            ...row,
            routes: row.routes.map((route) => ({
              ...route,
              windows: route.windows.map((window) => ({
                ...window,
                shared: true,
                bucket: `old-${window.bucket}`,
              })),
            })),
          }
    ),
  }).providers;
  assert.equal(retired?.periods.length, 3);
  assert.equal(retired?.sharedCapacity, false);
  assert.equal(retired?.unknownLimit, false);
  const [missingMinute] = aggregateHistory({
    ...history,
    sinceLastGap: true,
    readings: history.readings.filter(
      (row) => row.at !== since + WEEK + MINUTE
    ),
  }).providers;
  assert.equal(missingMinute?.periods.length, 2);
  const [boundary] = aggregateHistory({
    ...history,
    sinceLastGap: true,
    readings: history.readings.filter((row) => row.at !== to - 2 * WEEK),
  }).providers;
  assert.equal(boundary?.periods.length, 2);
  const [learning] = aggregateHistory({
    ...history,
    sinceLastGap: true,
    operations: history.operations.filter(
      (row) => row.bucket !== to - 2 * WEEK
    ),
  }).providers;
  assert.equal(learning?.periods.length, 1);
});

const openingSample = (
  at: number,
  start: number,
  end: number,
  debit: number
) => {
  const route = historyRoute(at, start, end);
  return {
    at,
    routes: [
      {
        ...route,
        windows: route.windows.slice(0, 1).map((window) => ({
          ...window,
          cadence: "fixed" as const,
          remaining: 20_000 - debit,
        })),
      },
    ],
  };
};

test("a late predecessor cannot stale a fresh opening or erase an opening debit", () => {
  const { input, from, to } = makeHistoryFixture();
  const history = {
    ...input,
    readings: [
      openingSample(from - 3 * MINUTE, from - WEEK, from, 0),
      ...input.readings.map(({ at }) => openingSample(at, from, to, 15)),
    ],
  };
  const [forecast] = aggregateHistory(history).providers;
  assert.equal(forecast?.resetsAmbiguous, true);
  const [gauge] = aggregateHistory({
    ...history,
    sinceLastGap: true,
  }).providers;
  assert.equal(gauge?.resetsAmbiguous, false);
  assert.equal(gauge?.periods[0]?.burn, 15);
  const [late] = aggregateHistory({
    ...history,
    sinceLastGap: true,
    readings: history.readings.filter((row) => row.at !== from),
  }).providers;
  assert.equal(late?.resetsAmbiguous, true);
});

test("a failed capture before a refill cannot hide the new cycle's first debit", () => {
  const { input, from, to } = makeHistoryFixture();
  for (const offset of [0, MINUTE / 2]) {
    const first = from + offset;
    const readings = [
      openingSample(first - 2 * MINUTE, from - WEEK, from, 0),
      {
        at: first - MINUTE,
        regular: true,
        routes: [],
        unavailable: true as const,
      },
      ...input.readings.map(({ at }) =>
        openingSample(at + offset, from, to, 17_000)
      ),
    ];
    const [gauge] = aggregateHistory({
      ...input,
      sinceLastGap: true,
      readings,
    }).providers;
    assert.equal(gauge?.periods[0]?.burn, 17_000);
    assert.equal(gauge?.resetsAmbiguous, false);
    assert.equal(gauge?.periods[0]?.peaks[0]?.demand, 17_000);
  }
});

test("a missed predecessor still permits a verified weekly and calendar opening", () => {
  const { input, from, to } = makeHistoryFixture();
  const day = WEEK / 7;
  const after = input.readings.map(({ at }) => {
    const time = at + MINUTE / 2;
    const start = from + Math.floor((time - from) / day) * day;
    const reading = openingSample(time, from, to, 8000);
    return {
      at: time,
      routes: reading.routes.map((route) => ({
        ...route,
        windows: route.windows.flatMap((w) => [
          w,
          {
            ...w,
            bucket: "day",
            cadence: "calendar_day" as const,
            timeZone: "UTC",
            periodMs: day,
            resetAt: start + day,
            remaining: start === from ? w.remaining : (w.limit ?? 0),
          },
        ]),
      })),
    };
  });
  const [gauge] = aggregateHistory({
    ...input,
    sinceLastGap: true,
    readings: [
      // Establish that the provider existed before this reporting week.
      openingSample(from - 1.5 * MINUTE, from - WEEK, from, 0),
      { at: from - MINUTE / 2, routes: [], unavailable: true },
      ...after,
    ],
  }).providers;
  assert.equal(gauge?.resetsAmbiguous, false);
  assert.equal(gauge?.periods[0]?.burn, 8000);
  assert.equal(gauge?.periods[0]?.peaks[0]?.demand, 8000);
});
