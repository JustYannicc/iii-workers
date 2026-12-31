// Run from live-usage.ts on its disposable PostgreSQL instance.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Result } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  fenced,
  lookup,
  release,
  renew,
  takeOver,
} from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";

const ttl = 30_000;

const startSuccessor = (previous: Generation) =>
  startRuntime({
    pool: previous.pool,
    owner: randomUUID(),
    previous,
    ttlMs: ttl,
    renewMs: 5000,
    pauseMs: 10_000,
    drainMs: 90_000,
    recover: (token) => check(token),
    probe: () => Effect.succeed(true),
  });

// Start the contenders outside the transaction so they use their own sessions.
// Commit only once PostgreSQL has actually blocked them on the lease row.
const behindLock = <A, E>(
  previous: Generation,
  hold: "renew" | "expire" | "shared",
  count: number,
  operation: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  Effect.gen(function* race() {
    const sql = yield* SqlClient.SqlClient;
    const ready = yield* Deferred.make<undefined>();
    const attempts = yield* Effect.forkChild(
      Deferred.await(ready).pipe(Effect.andThen(operation))
    );
    yield* sql.withTransaction(
      Effect.gen(function* holdLease() {
        if (hold === "shared") {
          // Expiry alone cannot dislodge a backend holding a shared lock.
          const held = yield* sql`SELECT 1 FROM pool_leases
            WHERE pool=${previous.pool} AND expires_at <= clock_timestamp() FOR KEY SHARE`;
          assert.equal(held.length, 1);
        } else {
          yield* renew(previous, ttl);
        }
        yield* Deferred.succeed(ready, undefined);
        yield* waitFor(
          "sessions waiting for the lease",
          sql`WITH RECURSIVE waiting(pid) AS (
                SELECT pg_backend_pid()
                UNION
                SELECT l.pid FROM pg_locks l JOIN waiting w
                  ON w.pid = ANY(pg_blocking_pids(l.pid)) WHERE NOT l.granted
              ) SELECT pid FROM waiting WHERE pid <> pg_backend_pid()`.pipe(
            Effect.map((rows) => rows.length === count),
            Effect.orDie
          ),
          { within: 5000 }
        );
        if (hold === "expire") {
          // Shorten the live lease only after observing the waiter. Keep
          // the row locked until the database itself reports expiry.
          yield* renew(previous, 10);
          yield* waitFor(
            "lease expiry under lock",
            sql`SELECT 1 FROM pool_leases WHERE pool=${previous.pool}
              AND expires_at <= clock_timestamp()`.pipe(
              Effect.map((rows) => rows.length === 1),
              Effect.orDie
            ),
            { within: 5000 }
          );
          assert.equal(attempts.pollUnsafe(), undefined);
        }
      })
    );
    return yield* Fiber.join(attempts);
  });

const contend = (previous: Generation, hold: "renew" | "expire" | "shared") =>
  Effect.gen(function* successors() {
    const owners =
      hold === "shared" ? [randomUUID(), randomUUID()] : [randomUUID()];
    const results = yield* behindLock(
      previous,
      hold,
      owners.length,
      Effect.forEach(
        owners,
        (owner) => Effect.result(takeOver(previous, owner, ttl)),
        { concurrency: "unbounded" }
      )
    );
    const winners = results.filter(Result.isSuccess);
    assert.equal(winners.length, hold === "renew" ? 0 : 1);
    for (const result of results.filter(Result.isFailure)) {
      assert.equal(result.failure._tag, "LeaseLost");
    }
    return winners[0]?.success;
  });

export const proveTakeover = Effect.gen(function* proveTakeover() {
  const sql = yield* SqlClient.SqlClient;
  const pool = randomUUID();
  const first = yield* acquire(pool, randomUUID(), ttl);
  const owner = randomUUID();
  const missing = randomUUID();
  const refused = (previous: Generation) =>
    Effect.flip(takeOver(previous, owner, ttl));
  assert.equal((yield* refused({ ...first, pool: missing }))._tag, "LeaseLost");
  assert.deepEqual(
    yield* sql`SELECT 1 FROM pool_leases WHERE pool=${missing}`,
    []
  );
  assert.equal((yield* refused(first))._tag, "LeaseLost");
  yield* contend(first, "renew");
  yield* check(first);
  const delayed = yield* behindLock(
    first,
    "expire",
    1,
    Effect.flip(renew(first, ttl))
  );
  assert.equal(delayed._tag, "LeaseLost");
  assert.equal((yield* Effect.flip(check(first)))._tag, "LeaseLost");
  assert.equal(
    (yield* refused({ ...first, owner: randomUUID() }))._tag,
    "LeaseLost"
  );
  assert.equal(
    (yield* Effect.flip(takeOver(first, first.owner, ttl)))._tag,
    "LeaseLost"
  );
  assert.equal(
    (yield* Effect.flip(takeOver(first, owner, 0)))._tag,
    "LeaseLost"
  );

  const next = yield* contend(first, "shared");
  assert.ok(next);
  assert.equal(next.generation, first.generation + 1);
  assert.notEqual(next.owner, first.owner);
  assert.deepEqual(yield* lookup(pool, next.owner), next);
  for (const stale of [
    check(first),
    renew(first, ttl),
    release(first),
    fenced(first, Effect.die("stale writer admitted")),
  ]) {
    assert.equal((yield* Effect.flip(stale))._tag, "LeaseLost");
  }
  yield* check(next);
  yield* release(next);

  // The supervisor checked next. Another owner won and expired before start.
  const other = yield* acquire(pool, randomUUID(), ttl);
  yield* release(other);
  assert.equal((yield* refused(next))._tag, "LeaseLost");
  assert.equal(
    (yield* refused({ ...next, owner: other.owner }))._tag,
    "LeaseLost"
  );
  // Runtime startup must refuse the stale or missing predecessor even
  // though ordinary acquisition could now succeed for either pool.
  for (const prior of [next, { ...next, pool: missing }]) {
    const failure = yield* Effect.scoped(Effect.flip(startSuccessor(prior)));
    assert.equal(failure._tag, "LeaseLost");
  }
  const replacement = yield* takeOver(other, owner, ttl);
  assert.deepEqual(replacement, {
    pool,
    owner,
    generation: other.generation + 1,
  });
  yield* check(replacement);
  const afterExpiry = yield* contend(replacement, "expire");
  assert.ok(afterExpiry);
  assert.equal(afterExpiry.generation, replacement.generation + 1);
  yield* check(afterExpiry);
  yield* release(afterExpiry);
  yield* Effect.scoped(
    Effect.gen(function* replaceRuntime() {
      const runtime = yield* startSuccessor(afterExpiry);
      assert.equal(runtime.token.generation, afterExpiry.generation + 1);
      assert.notEqual(runtime.token.owner, afterExpiry.owner);
      assert.equal(yield* runtime.ready, true);
      assert.equal((yield* Effect.flip(check(afterExpiry)))._tag, "LeaseLost");
      assert.equal((yield* refused(afterExpiry))._tag, "LeaseLost");
    })
  );
});
