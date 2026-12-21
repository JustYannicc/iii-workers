// Against a fresh, disposable database on a random loopback port only.
// Proves the capture barrier: while a session holds pg_advisory_lock(173045, -1)
// across its read-only snapshot, a price write waits and commits only after
// the unlock; and the capture, record, seal, prune and a price write queued on
// one another all finish, in either order, without a deadlock.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Redacted,
  Schedule,
} from "effect";
import { SqlClient } from "effect/sql";

import { bucketTime, quarter } from "../src/contracts.ts";
import type { Turn } from "../src/contracts.ts";
import { day, initialize, record, seal } from "../src/ingest.ts";
import { savePrices, sweep } from "../src/maintenance.ts";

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
const options = {
  database: "postgres",
  host: "127.0.0.1",
  port,
  username: "postgres",
  password: Redacted.make(password),
};
// The writers' pool, and the capture's own single connection, as the issuer
// holds its session lock on one connection of its own.
const pg = PgClient.layer(options);
const captureConnection = PgClient.layer({ ...options, maxConnections: 1 });
const note = (line: string) => {
  process.stdout.write(`PASS ${line}\n`);
};

// Within the retention window, so prune keeps every version.
const prices = (n: number) => ({
  retrieved: Date.now() - 10 * day + n,
  hash: "c".repeat(64),
  rates: {},
});

const turn = (bucket: number): Turn => ({
  bucket,
  team: "one",
  provider: "example",
  model: "small",
  input: 10,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  actualUsd: null,
  latencyMs: 100,
  generationMs: 100,
  waitMs: null,
  peakStreams: 1,
  status: "ok",
  final: true,
});

// How many backends wait on an advisory lock that `holder` blocks.
const waitingBehind = (holder: number) =>
  Effect.gen(function* countWaiting() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      waiting: number;
    }>`SELECT count(*)::int AS waiting FROM pg_locks
      WHERE locktype = 'advisory' AND NOT granted
        AND ${holder}::int = ANY(pg_blocking_pids(pid))`;
    return row?.waiting ?? 0;
  });

// Until `count` backends wait behind `holder`, or `done` says to stop looking.
const blockedBehind = (
  holder: number,
  count: number,
  done: () => boolean = () => false
) =>
  waitingBehind(holder).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("5 millis"),
      until: (waiting) => waiting >= count || done(),
    })
  );

const rates = Effect.gen(function* countRates() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    n: number;
  }>`SELECT count(*)::int AS n FROM ledger_rates`;
  return row?.n ?? -1;
});

const program = Effect.gen(function* proveBarrier() {
  const sql = yield* SqlClient.SqlClient;
  const capture = Context.get(
    yield* Layer.build(captureConnection),
    SqlClient.SqlClient
  );
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname='public'`,
    []
  );
  yield* initialize;
  const [self] = yield* capture<{
    pid: number;
  }>`SELECT pg_backend_pid() AS pid`;
  assert.ok(self !== undefined);

  // 1. The issuer's order: session lock, then the read-only snapshot.
  yield* capture`SELECT pg_advisory_lock(173045, -1)`;
  const writer = yield* Effect.forkChild(savePrices(prices(1000)));
  // Without the barrier the write would finish here instead of waiting.
  yield* blockedBehind(self.pid, 1, () => writer.pollUnsafe() !== undefined);
  assert.equal(writer.pollUnsafe(), undefined, "the price write did not wait");
  yield* capture`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`;
  const [seen] = yield* capture<{
    n: number;
  }>`SELECT count(*)::int AS n FROM ledger_rates`;
  // The write is still waiting after the snapshot is taken.
  yield* blockedBehind(self.pid, 1);
  yield* capture`COMMIT`;
  assert.equal(seen?.n, 0);
  assert.equal(yield* rates, 0);
  assert.equal(writer.pollUnsafe(), undefined);
  yield* capture`SELECT pg_advisory_unlock(173045, -1)`;
  yield* Fiber.join(writer);
  assert.equal(yield* rates, 1);
  note(
    "a price write waits for the capture's session lock and commits after the unlock"
  );

  // 2. Everything queued behind a capture: price write, record, seal, prune.
  const bucket = bucketTime(Date.now()) - 2 * day;
  yield* capture`SELECT pg_advisory_lock(173045, -1)`;
  const queued = yield* Effect.forkChild(
    Effect.all(
      [
        savePrices(prices(2000)),
        record({ deliveryId: randomUUID(), turn: turn(bucket) }),
        seal({ bucket: bucket + quarter, poolSafe: false, teams: [] }),
        sweep(181),
      ],
      { concurrency: "unbounded" }
    )
  );
  yield* blockedBehind(self.pid, 4);
  yield* capture`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`;
  const [held] = yield* capture<{
    attempts: number;
    seals: number;
    prices: number;
  }>`SELECT (SELECT count(*)::int FROM ledger_attempts) AS attempts,
    (SELECT count(*)::int FROM ledger_intervals) AS seals,
    (SELECT count(*)::int FROM ledger_rates) AS prices`;
  yield* capture`COMMIT`;
  assert.deepEqual(held, { attempts: 0, seals: 0, prices: 1 });
  yield* capture`SELECT pg_advisory_unlock(173045, -1)`;
  yield* Fiber.join(queued);
  assert.equal(yield* rates, 2);
  note(
    "price write, record, seal and prune queued behind a capture all finish after it"
  );

  // 3. The reverse: a capture arriving while the real writers hold their
  // locks, uncommitted, waits for their commits and sees their rows.
  const later = bucket + 4 * quarter;
  const takeCapture = Effect.gen(function* lateCapture() {
    yield* capture`SELECT pg_advisory_lock(173045, -1)`;
    yield* capture`BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY`;
    const [row] = yield* capture<{
      attempts: number;
      seals: number;
      prices: number;
    }>`SELECT (SELECT count(*)::int FROM ledger_attempts) AS attempts,
      (SELECT count(*)::int FROM ledger_intervals) AS seals,
      (SELECT count(*)::int FROM ledger_rates) AS prices`;
    yield* capture`COMMIT`;
    yield* capture`SELECT pg_advisory_unlock(173045, -1)`;
    return row;
  });
  // Run `work` in a transaction that stays open until the capture queues
  // behind it; record, seal, savePrices and sweep nest in it as savepoints,
  // so their locks are held to its commit.
  const heldWhileCaptureArrives = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* holdThenCapture() {
      const locked = yield* Deferred.make<number>();
      const holder = yield* Effect.forkChild(
        sql.withTransaction(
          Effect.gen(function* holdLocks() {
            yield* work;
            const [me] = yield* sql<{
              pid: number;
            }>`SELECT pg_backend_pid() AS pid`;
            const pid = me?.pid ?? -1;
            yield* Deferred.succeed(locked, pid);
            yield* blockedBehind(pid, 1);
          })
        )
      );
      yield* Deferred.await(locked);
      const late = yield* Effect.forkChild(takeCapture);
      yield* Fiber.join(holder);
      return yield* Fiber.join(late);
    });
  const shared = yield* heldWhileCaptureArrives(
    Effect.all([
      record({ deliveryId: randomUUID(), turn: turn(later) }),
      seal({ bucket: later + quarter, poolSafe: false, teams: [] }),
      savePrices(prices(3000)),
    ])
  );
  assert.deepEqual(shared, { attempts: 2, seals: 2, prices: 3 });
  // An expired attempt that only the held prune removes.
  yield* sql`INSERT INTO ledger_attempts(delivery,bucket,turn,stale)
    VALUES (${randomUUID()},${bucket - 31 * day},${JSON.stringify(turn(bucket - 31 * day))}::jsonb,false)`;
  const pruned = yield* heldWhileCaptureArrives(sweep(181));
  assert.deepEqual(pruned, { attempts: 2, seals: 2, prices: 3 });
  note(
    "a capture arriving while record, seal and a price write together, or prune, hold their locks waits for their commits"
  );

  const after = yield* Effect.all(
    [
      record({ deliveryId: randomUUID(), turn: turn(later + 2 * quarter) }),
      seal({ bucket: later + 3 * quarter, poolSafe: false, teams: [] }),
      sweep(181),
      savePrices(prices(4000)),
      takeCapture,
    ],
    { concurrency: "unbounded" }
  );
  assert.equal(after.length, 5);
  assert.equal(yield* rates, 4);
  note("all of them at once finish, with no deadlock");

  const [deadlocks] = yield* sql<{
    n: number;
  }>`SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = 'postgres'`;
  assert.equal(deadlocks?.n, 0);
  note("PostgreSQL counted no deadlocks");
}).pipe(Effect.scoped, Effect.timeout("60 seconds"));

await Effect.runPromise(program.pipe(Effect.provide(pg)));
