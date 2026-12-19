import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";
import { test } from "vitest";

import { alerts } from "../src/alarms.ts";
import { evaluate, initialize, observeLateFailures } from "../src/incidents.ts";
import { exceedsFailureRate } from "../src/projection.ts";

test("a completed failure interval warns on the first observation while a shortfall waits", async () => {
  const at = Date.UTC(2026, 0, 5, 12, 14);
  const provider = "alpha";
  const signals = alerts({
    annualLimit: null,
    breaches: new Set(),
    failures: new Map([[provider, true]]),
    missing: false,
    projection: { asOf: null, enrolled: null, stages: [] },
    status: {
      asOf: at,
      incidents: [],
      providers: [
        {
          provider,
          state: "low",
          healthy: 1,
          paid: 1,
          deficit: 1,
          exhaustionAt: at + 600_000,
          nextResetAt: at + 900_000,
          unit: "requests",
        },
      ],
    },
  });
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* checkFailureWarning() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const observe = (minute: number) =>
        sql.withTransaction(
          evaluate({
            at: at + minute * 60_000,
            observedProviders: [provider],
            signals: minute === 0 ? signals : [],
          })
        );
      const opened = yield* observe(0);
      assert.deepEqual(opened, [
        {
          provider,
          kind: "failures",
          severity: "warning",
          openedAt: at,
          updatedAt: at,
        },
      ]);
      assert.deepEqual(yield* observe(0), opened);
      assert.equal((yield* observe(1)).length, 1);
      assert.equal((yield* observe(2)).length, 1);
      assert.deepEqual(yield* observe(3), []);
    }).pipe(Effect.provide(live))
  );
});

test("a late failure on the same capture interrupts only its own recovery", async () => {
  const at = Date.UTC(2026, 0, 5, 12);
  const minute = (n: number) => at + n * 60_000;
  const provider = "alpha";
  const failure = {
    provider,
    kind: "failures",
    severity: "warning",
    details: "Completed interval over threshold.",
  } as const;
  const capacity = {
    ...failure,
    kind: "capacity",
    severity: "critical",
  } as const;
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* checkLateInterval() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const capture = minute(30);
      const observe = (n: number) =>
        sql.withTransaction(
          evaluate({
            at: minute(n),
            observedProviders: [provider],
            signals: n === 0 ? [capacity] : [],
            paused:
              n === 30
                ? new Map([[provider, new Set(["failures", "capacity"])]])
                : new Map(),
          })
        );
      yield* observe(0);
      yield* sql`INSERT INTO watch_evaluation_clock (provider,at_ms) VALUES ('/capture',${at})`;
      const first = sql.withTransaction(observeLateFailures(at, at, [failure]));
      yield* first;
      yield* first;
      assert.equal((yield* observe(15)).length, 2);
      yield* observe(16);
      yield* observe(30);
      yield* sql`UPDATE watch_evaluation_clock SET at_ms=${capture} WHERE provider='/capture'`;
      const late = sql.withTransaction(
        observeLateFailures(minute(31), capture, [failure, capacity])
      );
      yield* late;
      yield* late;
      const remaining = yield* observe(45);
      assert.deepEqual(
        remaining.map((row) => row.kind),
        ["failures"]
      );
      assert.equal(remaining[0]?.openedAt, at);
      yield* late;
      assert.equal((yield* observe(46)).length, 1);
      assert.deepEqual(yield* observe(47), []);
    }).pipe(Effect.provide(live))
  );
});

test("failure rates must strictly exceed the configured decimal threshold", () => {
  for (const [threshold, requests, equal] of [
    [0.05, 10_000, 500],
    [0.29, 100, 29],
    [0.57, 100, 57],
    [0.58, 100, 58],
    [0.69, 10_000, 6900],
    [0.00125, 800, 1],
    [1e-7, 10_000_000, 1],
  ] as const) {
    assert.equal(exceedsFailureRate(equal - 1, requests, threshold), false);
    assert.equal(exceedsFailureRate(equal, requests, threshold), false);
    assert.equal(exceedsFailureRate(equal + 1, requests, threshold), true);
  }
  assert.equal(exceedsFailureRate(0, 100, 0), false);
  assert.equal(exceedsFailureRate(1, 100, 0), true);
  assert.equal(exceedsFailureRate(100, 100, 1), false);
  assert.equal(exceedsFailureRate(1, 3, 0.3333333333333333), true);
  assert.equal(exceedsFailureRate(1, 3, 0.33333333333333337), false);
});

test("a newer capture in the same minute can open a failure without another forecast tick", async () => {
  const at = Date.UTC(2026, 0, 5, 12, 14);
  const provider = "alpha";
  const capacity = {
    provider,
    kind: "capacity",
    severity: "warning",
    details: "Forecast shortfall.",
  } as const;
  const failure = {
    ...capacity,
    kind: "failures",
    details: "Failure rate exceeded.",
  };
  const db = databaseInMemory();
  const live = sqlClient().pipe(
    Layer.provide(
      db.layer.pipe(Layer.provideMerge(testLayer({ name: "watch" })))
    )
  );
  await Effect.runPromise(
    Effect.gen(function* checkNewCapture() {
      yield* initialize;
      const sql = yield* SqlClient.SqlClient;
      const observedProviders = [provider];
      yield* sql.withTransaction(
        evaluate({ at, observedProviders, signals: [capacity] })
      );
      yield* sql`INSERT INTO watch_evaluation_clock (provider,at_ms) VALUES ('/capture',${at})`;
      const second = sql.withTransaction(
        evaluate({
          at,
          observedProviders,
          signals: [capacity, failure],
          failureCaptures: new Map([[provider, at]]),
        })
      );
      const opened = yield* second;
      assert.deepEqual(
        opened.map((row) => [row.kind, row.severity]),
        [["failures", "warning"]]
      );
      assert.deepEqual(yield* second, opened);
      const next = yield* sql.withTransaction(
        evaluate({ at: at + 60_000, observedProviders, signals: [capacity] })
      );
      assert.deepEqual(
        next.map((row) => row.kind),
        ["failures", "capacity"]
      );
    }).pipe(Effect.provide(live))
  );
});
