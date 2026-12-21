// Against a fresh, disposable database on a random loopback port only.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Clock, Deferred, Effect, Fiber, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";

import { bucketTime, quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import {
  day,
  ingestion,
  initialize,
  record,
  retentionTime,
  seal,
} from "../src/ingest.ts";
import { savePrices, sweep } from "../src/maintenance.ts";
import { snapshot } from "../src/prices.ts";
import { operations, report } from "../src/queries.ts";

const port = Number(process.env.LEDGER_TEST_PORT);
const password = process.env.LEDGER_TEST_PASSWORD;
assert.ok(
  Number.isInteger(port) &&
    port > 1024 &&
    port !== 5432 &&
    port <= 65_535 &&
    password !== undefined &&
    password.length > 0
);
const pg = PgClient.layer({
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
});
const bucket = bucketTime(Date.now()) - 2 * day;
const turn: Turn = {
  bucket,
  team: "one",
  provider: "example",
  model: "small",
  input: 80,
  output: 10,
  cacheRead: 25,
  cacheWrite: 5,
  actualUsd: 0.1,
  latencyMs: 100,
  generationMs: 500,
  waitMs: 0,
  peakStreams: 2,
  status: "ok",
  final: true,
};
const version = (retrieved: number, input: number) =>
  savePrices({
    retrieved,
    ...snapshot(
      JSON.stringify({
        example: {
          id: "example",
          models: {
            small: {
              id: "small",
              cost: { input, output: 10, cache_read: 1, cache_write: 4 },
            },
          },
        },
      })
    ),
  });
const callback = () => Effect.succeed({ since: 0, intervals: [] });

// A late seal must wait for cleanup to commit and see that the quarter expired.
const lateSeal = Effect.scoped(
  Effect.gen(function* verifyLateSeal() {
    const sql = yield* SqlClient.SqlClient;
    const clock = yield* TestClock.make();
    const expired = bucketTime(Date.now()) - 31 * day;
    const expires = expired + 30 * day;
    // The writer clock stays behind the database throughout this test.
    yield* clock.setTime(expires);
    const timed = Effect.provideService(Clock.Clock, clock);
    yield* sql`INSERT INTO ledger_attempts(delivery,bucket,turn,stale)
      VALUES (${randomUUID()},${expired},${JSON.stringify({ ...turn, bucket: expired })}::jsonb,false)`;
    const samples: number[] = [];
    const writer = ingestion((millis) => {
      samples.push(millis);
    });
    const locked = yield* Deferred.make<undefined>();
    const cleaner = yield* Effect.forkChild(
      sql.withTransaction(
        Effect.gen(function* cleanWhileWaiting() {
          // Keep the real sweep lock until the second connection is waiting.
          yield* sweep(181);
          yield* Deferred.succeed(locked, undefined);
          yield* sql`SELECT 1 FROM pg_locks WHERE locktype='advisory' AND NOT granted
          AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`.pipe(
            Effect.repeat({ while: (rows) => rows.length === 0 })
          );
          assert.deepEqual(samples, []);
          return yield* retentionTime;
        })
      )
    );
    yield* Deferred.await(locked);
    const result = yield* Effect.result(
      timed(writer.seal({ bucket: expired, poolSafe: false, teams: [] }))
    );
    const beforeRelease = yield* Fiber.join(cleaner);
    assert.equal(samples.length, 1);
    assert.ok(samples[0] !== undefined && samples[0] >= beforeRelease);
    assert.equal(result._tag, "Failure");
    assert.equal(result.failure.reason, "expired");
    const retry = yield* Effect.flip(
      timed(
        writer.record({
          deliveryId: randomUUID(),
          turn: { ...turn, bucket: expired },
        })
      )
    );
    assert.equal(retry.reason, "expired");
    assert.equal(samples.length, 2);
    assert.ok(samples[1] !== undefined && samples[1] >= beforeRelease);
    assert.deepEqual(yield* sql`SELECT 1 FROM ledger_attempts`, []);
    assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
  })
).pipe(Effect.timeout("10 seconds"));

const verify = Effect.gen(function* verifyLedger() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* initialize;
  yield* initialize;
  yield* version(bucket - 3 * day, 2);
  yield* version(bucket + 1, 9);
  const privateTurn = { ...turn, prompt: "synthetic-private-canary" };
  assert.equal(
    (yield* Effect.flip(
      record({ deliveryId: randomUUID(), turn: privateTurn })
    ))._tag,
    "LedgerError"
  );
  const delivery = { deliveryId: randomUUID(), turn };
  const samples: number[] = [];
  const writer = ingestion((millis) => {
    samples.push(millis);
  });
  const results = yield* Effect.all(
    Array.from({ length: 8 }, () => record(delivery)),
    { concurrency: "unbounded" }
  );
  assert.equal(results.filter((r) => !r.duplicate).length, 1);
  assert.equal(
    (yield* Effect.flip(record({ ...delivery, turn: { ...turn, output: 11 } })))
      ._tag,
    "LedgerError"
  );
  const retry = {
    deliveryId: randomUUID(),
    turn: { ...turn, final: false, status: "throttled" as const },
  };
  assert.deepEqual(samples, []);
  yield* writer.record(retry);
  assert.equal(samples.length, 1);
  assert.deepEqual(
    yield* sql`SELECT version::text, estimate, stale FROM ledger_attempts`,
    Array.from({ length: 2 }, () => ({
      version: String(bucket - 3 * day),
      estimate: 245 / 1_000_000,
      stale: true,
    }))
  );
  // A later import predating this bucket must not reprice existing deliveries.
  yield* version(bucket - 1, 9);
  const confirmation = { bucket, poolSafe: false, teams: [] };
  assert.deepEqual(yield* writer.seal(confirmation), { duplicate: false });
  assert.equal(samples.length, 2);
  assert.deepEqual(yield* seal(confirmation), { duplicate: true });
  assert.equal(samples.length, 2);
  const [comparison] = yield* sql<{
    fresh: number;
    savings: number;
    mixed: number;
    stale: boolean;
  }>`
    SELECT (cells #>> '{0,summary,allFreshUsd}')::float8 AS fresh,
           (cells #>> '{0,summary,cacheSavingsUsd}')::float8 AS savings,
           (cells #>> '{0,summary,estimatedUsd}')::float8 AS mixed,
           (cells #>> '{0,summary,stalePrices}')::boolean AS stale
    FROM ledger_intervals WHERE bucket=${bucket}`;
  assert.deepEqual(comparison, {
    fresh: 520 / 1_000_000,
    savings: 30 / 1_000_000,
    mixed: 490 / 1_000_000,
    stale: true,
  });
  assert.deepEqual(yield* record(delivery), { duplicate: true });
  assert.equal(
    (yield* Effect.flip(record({ deliveryId: randomUUID(), turn })))._tag,
    "LedgerError"
  );
  yield* seal({ ...confirmation, bucket: bucket + quarter });
  assert.deepEqual(
    yield* operations({ from: bucket - quarter, to: bucket + 2 * quarter }),
    [
      {
        bucket,
        provider: "example",
        requests: 1,
        throttles: 1,
        failures: 0,
        blocked: 0,
      },
      {
        bucket: bucket + quarter,
        provider: "",
        requests: 0,
        throttles: 0,
        failures: 0,
        blocked: 0,
      },
    ]
  );
  const mixedBucket = bucket + 2 * quarter;
  for (const output of [null, 10, null]) {
    yield* record({
      deliveryId: randomUUID(),
      turn: { ...turn, bucket: mixedBucket, output },
    });
  }
  yield* seal({ ...confirmation, bucket: mixedBucket });
  assert.deepEqual(
    yield* sql`
    SELECT cells #> '{0,measuredTokens}' AS measured, cells #> '{0,summary,output}' AS output
    FROM ledger_intervals WHERE bucket=${mixedBucket}`,
    [{ measured: 90, output: null }]
  );
  const before = yield* report({ days: 90 }, callback);
  assert.equal(before.current.state, "missing");
  const { from } = before.previous;
  const { to } = before.current;
  yield* sql`INSERT INTO ledger_intervals(bucket,certificate,cells)
    SELECT stamp,jsonb_build_object('bucket',stamp,'teams','[]'::jsonb,'poolSafe',false),'[]'::jsonb
    FROM generate_series(${from}::bigint,${to - quarter}::bigint,${quarter}::bigint) AS stamp ON CONFLICT DO NOTHING`;
  const after = yield* report({ days: 90 }, callback);
  assert.equal(after.previous.pool?.requests, 0);
  assert.equal(after.current.state, "suppressed");
  // Age the synthetic rows without changing the database clock.
  yield* sql`UPDATE ledger_attempts SET bucket = bucket - ${31 * day}::bigint`;
  yield* sweep(181);
  assert.deepEqual(yield* sql`SELECT 1 FROM ledger_attempts`, []);
  assert.equal(
    (yield* operations({ from: bucket, to: bucket + quarter }))[0]?.requests,
    1
  );
  yield* sql`UPDATE ledger_intervals SET bucket = bucket - ${184 * day}::bigint`;
  yield* sweep(181);
  assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
  yield* lateSeal;
});
await Effect.runPromise(verify.pipe(Effect.provide(pg)));
