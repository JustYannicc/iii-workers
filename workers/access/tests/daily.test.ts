import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { dailyEnrollment, DailyEnrollmentError } from "../src/contracts.ts";
import { dateRange, offlineDaily, summarize } from "../src/daily.ts";

test("the range covers only real calendar dates and at most 181 days", () => {
  const from = "2024-01-01";
  assert.deepEqual(Effect.runSync(dateRange({ from, to: "2024-06-30" })), {
    start: Date.UTC(2024, 0, 1),
    end: Date.UTC(2024, 5, 30),
  });
  const reason = (to: string) =>
    Effect.runSync(Effect.flip(dateRange({ from, to }))).reason;
  assert.equal(reason("2024-07-01"), "range_too_long");
  for (const to of [
    from,
    "2023-12-31",
    "2024-02-30",
    "2024-2-29",
    "2024-02-29T00:00:00Z",
    "",
  ]) {
    assert.equal(reason(to), "invalid_range");
  }
});

test("pool sums include small teams without leaving a lone suppressed row", () => {
  const visible = { team: "gamma", enrolled: 3 };
  const small = { team: "beta", enrolled: 2 };
  const companion = { team: "alpha", enrolled: 4 };
  const day = "2024-01-01";
  assert.deepEqual(summarize(day, [companion, small, visible]), {
    day,
    total: 9,
    teams: [
      { team: "alpha", enrolled: "unavailable" },
      { team: "beta", enrolled: "unavailable" },
      visible,
    ],
  });
  assert.deepEqual(summarize(day, [small]), {
    day,
    total: 2,
    teams: [{ team: "beta", enrolled: "unavailable" }],
  });
  assert.deepEqual(
    summarize(day, [
      { team: "alpha", enrolled: 0 },
      small,
      visible,
      { team: "zeta", enrolled: 5 },
    ]),
    {
      day,
      total: 10,
      teams: [
        { team: "alpha", enrolled: "unavailable" },
        { team: "beta", enrolled: "unavailable" },
        { team: "gamma", enrolled: "unavailable" },
        { team: "zeta", enrolled: 5 },
      ],
    }
  );
});

test("without configuration the internal read fails closed", async () => {
  const worker = serve(offlineDaily).pipe(
    Layer.provideMerge(testLayer({ name: "access" }))
  );
  const failure = await Effect.runPromise(
    call(dailyEnrollment, { from: "2024-01-01", to: "2024-01-02" }).pipe(
      Effect.flip,
      Effect.provide(worker)
    )
  );
  assert.ok(failure instanceof DailyEnrollmentError);
  assert.equal(failure.reason, "unavailable");
});
