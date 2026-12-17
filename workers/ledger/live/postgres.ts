// Against a fresh, disposable database on a random loopback port only.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { bucketTime, quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import { day, initialize, record, seal } from "../src/ingest.ts";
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
  cacheWrite: 0,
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
              cost: { input, output: 10, cache_read: 1 },
            },
          },
        },
      })
    ),
  });
const callback = () => Effect.succeed({ since: 0, intervals: [] });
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
  yield* record(retry);
  assert.deepEqual(
    yield* sql`SELECT version::text, estimate, stale FROM ledger_attempts`,
    Array.from({ length: 2 }, () => ({
      version: String(bucket - 3 * day),
      estimate: 235 / 1_000_000,
      stale: true,
    }))
  );
  const confirmation = { bucket, poolSafe: false, teams: [] };
  assert.deepEqual(yield* seal(confirmation), { duplicate: false });
  assert.deepEqual(yield* seal(confirmation), { duplicate: true });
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
  yield* sweep(bucket + 31 * day, 181);
  assert.deepEqual(yield* sql`SELECT 1 FROM ledger_attempts`, []);
  assert.equal(
    (yield* operations({ from: bucket, to: bucket + quarter }))[0]?.requests,
    1
  );
  yield* sweep(bucket + 184 * day, 181);
  assert.deepEqual(yield* sql`SELECT 1 FROM ledger_intervals`, []);
});
await Effect.runPromise(verify.pipe(Effect.provide(pg)));
