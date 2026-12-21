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

const ttl = 30_000;

// Start the contenders outside the transaction so they use their own sessions.
// Commit only once PostgreSQL has actually blocked them on the lease row.
const contend = (previous: Generation, hold: "renew" | "expire" | "shared") =>
  Effect.gen(function* race() {
    const sql = yield* SqlClient.SqlClient;
    const ready = yield* Deferred.make<undefined>();
    const owners =
      hold === "shared" ? [randomUUID(), randomUUID()] : [randomUUID()];
    const attempts = yield* Effect.forkChild(
      Deferred.await(ready).pipe(
        Effect.andThen(
          Effect.forEach(
            owners,
            (owner) => Effect.result(takeOver(previous, owner, ttl)),
            { concurrency: "unbounded" }
          )
        )
      )
    );
    yield* sql.withTransaction(
      Effect.gen(function* holdLease() {
        if (hold === "renew") {
          yield* renew(previous, ttl);
        } else if (hold === "expire") {
          // The old row is still live in the contender's statement snapshot.
          yield* release(previous);
        } else {
          // Expiry alone cannot dislodge a backend holding a shared lock.
          const held = yield* sql`SELECT 1 FROM pool_leases
            WHERE pool=${previous.pool} AND expires_at <= clock_timestamp() FOR SHARE`;
          assert.equal(held.length, 1);
        }
        yield* Deferred.succeed(ready, undefined);
        yield* waitFor(
          "successors waiting for the lease",
          sql`WITH RECURSIVE waiting(pid) AS (
                SELECT pg_backend_pid()
                UNION
                SELECT l.pid FROM pg_locks l JOIN waiting w
                  ON w.pid = ANY(pg_blocking_pids(l.pid)) WHERE NOT l.granted
              ) SELECT pid FROM waiting WHERE pid <> pg_backend_pid()`.pipe(
            Effect.map((rows) => rows.length === owners.length),
            Effect.orDie
          ),
          { within: 5000 }
        );
      })
    );
    const results = yield* Fiber.join(attempts);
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
  yield* release(first);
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
  const replacement = yield* takeOver(other, owner, ttl);
  assert.deepEqual(replacement, {
    pool,
    owner,
    generation: other.generation + 1,
  });
  yield* check(replacement);
  const afterRelease = yield* contend(replacement, "expire");
  assert.ok(afterRelease);
  assert.equal(afterRelease.generation, replacement.generation + 1);
  yield* check(afterRelease);
});
