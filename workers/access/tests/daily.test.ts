import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, serve, testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { dailyEnrollment, DailyEnrollmentError } from "../src/contracts.ts";
import {
  dailyHandler,
  offlineDaily,
  summarize,
  validateWindows,
} from "../src/daily.ts";

const hour = 3_600_000;
const day = { from: 0, to: 24 * hour };

test("accepts ordered local days including both clock changes and gaps", () => {
  const windows = [
    { from: 0, to: 23 * hour },
    { from: 23 * hour, to: 48 * hour },
    { from: 52 * hour, to: 76 * hour },
  ];
  assert.equal(Effect.runSync(validateWindows(windows)), 76 * hour);
  const limit = Array.from({ length: 181 }, (_, i) => ({
    from: i * day.to,
    to: (i + 1) * day.to,
  }));
  assert.equal(Effect.runSync(validateWindows(limit)), 181 * day.to);
  assert.equal(
    Effect.runSync(Effect.flip(validateWindows([...limit, day]))).reason,
    "range_too_long"
  );
});

test("rejects empty, overlapping, reversed, fractional and out-of-range windows", () => {
  for (const windows of [
    [],
    [day, { from: day.to - 1, to: 2 * day.to - 1 }],
    [{ from: day.to, to: 2 * day.to }, day],
    [{ from: 0, to: 22 * hour }],
    [{ from: 0, to: 25 * hour + 1 }],
    [{ from: 0.5, to: day.to }],
    [{ from: 2 ** 53, to: 2 ** 53 + day.to }],
  ]) {
    assert.equal(
      Effect.runSync(Effect.flip(validateWindows(windows))).reason,
      "invalid_range"
    );
  }
});

test("pool sums include small teams without leaving a lone suppressed row", () => {
  const visible = { team: "gamma", enrolled: 3 };
  const small = { team: "beta", enrolled: 2 };
  const companion = { team: "alpha", enrolled: 4 };
  assert.deepEqual(summarize(day, [companion, small, visible]), {
    ...day,
    total: 9,
    teams: [
      { team: "alpha", enrolled: "unavailable" },
      { team: "beta", enrolled: "unavailable" },
      visible,
    ],
  });
  assert.deepEqual(summarize(day, [small]), {
    ...day,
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
      ...day,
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
