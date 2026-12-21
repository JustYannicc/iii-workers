import assert from "node:assert/strict";

import { DateTime, Effect, Layer, Schema } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { dailyEnrollment, DailyEnrollmentError } from "../src/contracts.ts";
import { dailyHandler, offlineDaily, validateWindows } from "../src/daily.ts";

const hour = 3_600_000;
const day = { from: 0, to: 24 * hour };

test("accepts ordered local days including both clock changes and gaps", () => {
  const windows = [
    { from: 0, to: 23 * hour },
    { from: 23 * hour, to: 48 * hour },
    { from: 52 * hour, to: 76 * hour },
  ];
  assert.equal(Effect.runSync(validateWindows(windows)), 76 * hour);
  const limit = Array.from({ length: 192 }, (_, i) => ({
    from: i * day.to,
    to: (i + 1) * day.to,
  }));
  assert.equal(Effect.runSync(validateWindows(limit)), 192 * day.to);
  assert.equal(
    Effect.runSync(Effect.flip(validateWindows([...limit, day]))).reason,
    "range_too_long"
  );
});

test("rejects empty, overlapping, reversed, fractional and out-of-range windows", () => {
  for (const windows of [
    [],
    [day, { from: day.to - hour, to: 2 * day.to - hour }],
    [{ from: day.to, to: 2 * day.to }, day],
    [{ from: 0, to: 22 * hour }],
    [{ from: 0, to: 26 * hour }],
    [{ from: 0.5, to: day.to }],
    [{ from: 2 ** 53, to: 2 ** 53 + day.to }],
  ]) {
    assert.equal(
      Effect.runSync(Effect.flip(validateWindows(windows))).reason,
      "invalid_range"
    );
  }
});

const localDay = (zone: string, date: string) => {
  const noon = DateTime.makeZonedUnsafe(Date.parse(`${date}T12:00:00Z`), {
    timeZone: zone,
  });
  const midnight = (value: typeof noon) =>
    DateTime.toEpochMillis(DateTime.startOf(value, "day"));
  return {
    from: midnight(noon),
    to: midnight(DateTime.add(noon, { days: 1 })),
  };
};

test("accepts Kathmandu (+05:45) and both New York clock changes", () => {
  const nepal = localDay("Asia/Kathmandu", "2026-01-02");
  const spring = localDay("America/New_York", "2026-03-08");
  const fall = localDay("America/New_York", "2026-11-01");
  assert.equal(nepal.from, Date.UTC(2026, 0, 1, 18, 15));
  assert.equal(spring.to - spring.from, 23 * hour);
  assert.equal(fall.to - fall.from, 25 * hour);
  assert.equal(Effect.runSync(validateWindows([nepal, spring, fall])), fall.to);
});

test("rejects either endpoint one millisecond or one minute off the grid", () => {
  for (const offset of [1, 60_000]) {
    for (const window of [
      { ...day, from: offset },
      { ...day, to: day.to + offset },
    ]) {
      assert.equal(
        Effect.runSync(Effect.flip(validateWindows([window]))).reason,
        "invalid_range"
      );
    }
  }
});

test("rejects the historical off-grid midnight in Monrovia in 1971", () => {
  const window = localDay("Africa/Monrovia", "1971-12-30");
  assert.equal(window.from, Date.UTC(1971, 11, 30, 0, 44, 30));
  assert.equal(
    Effect.runSync(Effect.flip(validateWindows([window]))).reason,
    "invalid_range"
  );
});

test("the wire requires verified history and omits team and user details", () => {
  const result = {
    verified: true as const,
    days: [
      {
        ...day,
        total: 2,
        teams: [{ team: "example", enrolled: 2 }],
        user: "member",
      },
    ],
  };
  assert.deepEqual(Schema.encodeSync(dailyEnrollment.json.output)(result), {
    verified: true,
    days: [{ ...day, total: 2 }],
  });
  const valid = Schema.is(dailyEnrollment.json.output);
  const numeric = { days: [{ ...day, total: 2 }] };
  assert.equal(valid(numeric), false);
  assert.equal(valid({ ...numeric, verified: false }), false);
  assert.equal(valid({ ...numeric, verified: true }), true);
});

test("without configuration the internal read fails closed", async () => {
  const worker = serve(offlineDaily).pipe(
    Layer.provideMerge(testLayer({ name: "access" }))
  );
  const failure = await Effect.runPromise(
    call(dailyEnrollment, { windows: [day] }).pipe(
      Effect.flip,
      Effect.provide(worker)
    )
  );
  assert.ok(failure instanceof DailyEnrollmentError);
  assert.equal(failure.reason, "unavailable");
});

test.each([
  undefined,
  "",
  "harness",
  "browser:tab",
  "mcp-apps",
  "other-worker",
  "ledger",
])(
  "only Ledger reaches validation regardless of metadata (caller %s)",
  async (name) => {
    const worker = serve(
      dailyHandler({ pool: "pool", owner: "owner", generation: 1 })
    ).pipe(
      Layer.provide(sqlLayer()),
      Layer.provideMerge(
        testLayer(
          name === undefined
            ? { name: "access" }
            : { name: "access", caller: { worker: name } }
        )
      )
    );
    const failure = await Effect.runPromise(
      call(
        dailyEnrollment,
        { windows: [] },
        { metadata: { worker: "ledger" } }
      ).pipe(Effect.flip, Effect.provide(worker))
    );
    assert.ok(failure instanceof DailyEnrollmentError);
    assert.equal(
      failure.reason,
      name === "ledger" ? "invalid_range" : "unavailable"
    );
  }
);
