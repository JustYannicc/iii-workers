// A status looks at the lease without a lock. What lets a request through
// still takes it, and a server that takes no writes counts as before.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { postgres } from "./team-postgres.ts";

const running = async <A, E>(
  body: (
    runtime: Effect.Success<ReturnType<typeof start>>,
    faults: string[]
  ) => Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  await Effect.runPromise(
    Effect.gen(function* run() {
      const faults: string[] = [];
      return yield* body(yield* start(faults), faults);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );

const start = (faults: string[]) =>
  startRuntime({
    pool: randomUUID(),
    owner: randomUUID(),
    ttlMs: 30_000,
    renewMs: 5000,
    drainMs: 1000,
    onLeaseFault: (fault) => {
      faults.push(fault);
    },
    recover: () => Effect.void,
    probe: () => Effect.succeed(true),
  });

// PostgreSQL notes the last transaction that locked or changed a row in it.
const lastLock = Effect.gen(function* readLastLock() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    xmax: string;
  }>`SELECT xmax::text FROM pool_leases`;
  assert.ok(row);
  return row.xmax;
});

test("only a status leaves the lease row alone", async () => {
  await running((runtime) =>
    Effect.gen(function* compare() {
      const before = yield* lastLock;
      assert.equal(yield* runtime.look, true);
      assert.equal(yield* lastLock, before);
      assert.equal(yield* runtime.ready, true);
      const checked = yield* lastLock;
      assert.notEqual(checked, before);
      yield* runtime.run(Effect.void);
      assert.notEqual(yield* lastLock, checked);
    })
  );
});

test.each([
  ["another owner", "UPDATE pool_leases SET owner = 'other'", "lease_lost"],
  [
    "an expired lease",
    "UPDATE pool_leases SET expires_at = clock_timestamp()",
    "lease_lost",
  ],
  [
    "a server that takes no writes",
    "SET default_transaction_read_only = on",
    "writer_defect",
  ],
])("a status finds %s", async (_, change, fault) => {
  await running((runtime, faults) =>
    Effect.gen(function* find() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql.unsafe(change);
      assert.equal(yield* runtime.look, false);
      assert.deepEqual(faults, [fault]);
      assert.equal(runtime.isStopped(), true);
    })
  );
});
