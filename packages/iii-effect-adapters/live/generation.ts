// Run only with a disposable PostgreSQL database on a random loopback port.
// The database must be empty. The lease table remains for inspection.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Fiber, Effect, Result } from "effect";
import { SqlClient } from "effect/sql";
import { waitFor } from "iii-effect";
import { startRuntime } from "iii-effect-adapters/pool-runtime";

import {
  acquire,
  check,
  createLeaseTable,
  fenced,
  heldFor,
  lookup,
  release,
  renew,
} from "../src/generation.ts";
import { pg } from "./scratch-pg.ts";

const verify = Effect.gen(function* verify() {
  const sql = yield* SqlClient.SqlClient;
  assert.deepEqual(
    yield* sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`,
    []
  );
  yield* createLeaseTable;
  yield* createLeaseTable;
  const pool = randomUUID();
  const ttl = 30_000;
  const tries = yield* Effect.all(
    Array.from({ length: 8 }, () =>
      Effect.result(acquire(pool, randomUUID(), ttl))
    ),
    { concurrency: "unbounded" }
  );
  const winners = tries.filter(Result.isSuccess);
  assert.equal(winners.length, 1);
  for (const result of tries.filter(Result.isFailure)) {
    assert.equal(result.failure._tag, "LeaseLost");
  }
  const first = winners[0]?.success;
  assert.ok(first);
  assert.equal(first.generation, 1);
  assert.deepEqual(yield* lookup(pool, first.owner), first);
  assert.equal(
    (yield* Effect.flip(lookup(pool, randomUUID())))._tag,
    "LeaseLost"
  );
  yield* renew(first, ttl);
  // A fresh lease outlasts a short act but not one longer than itself.
  yield* heldFor(first, ttl / 2);
  assert.equal(
    (yield* Effect.flip(heldFor(first, ttl + 60_000)))._tag,
    "LeaseLost"
  );
  yield* sql`CREATE TABLE effects (id int PRIMARY KEY)`;
  yield* fenced(first, sql`INSERT INTO effects VALUES (1)`);
  // Expiry while writing rolls back the whole transaction, including the
  // forced expiry. No sleep or dependence on scheduler timing.
  const expired = yield* Effect.flip(
    fenced(
      first,
      Effect.gen(function* expire() {
        yield* sql`INSERT INTO effects VALUES (2)`;
        yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool = ${pool}`;
      })
    )
  );
  assert.equal(expired._tag, "LeaseLost");
  yield* check(first);
  yield* release(first);
  // A released lease promises nothing more, even to its own generation.
  assert.equal((yield* Effect.flip(heldFor(first, 0)))._tag, "LeaseLost");
  const second = yield* acquire(pool, first.owner, ttl);
  assert.equal(second.generation, 2);
  for (const stale of [
    check(first),
    heldFor(first, 0),
    release(first),
    renew(first, ttl),
  ]) {
    assert.equal((yield* Effect.flip(stale))._tag, "LeaseLost");
  }
  assert.equal(
    (yield* Effect.flip(fenced(first, sql`INSERT INTO effects VALUES (3)`)))
      ._tag,
    "LeaseLost"
  );
  assert.deepEqual(yield* sql`SELECT id FROM effects`, [{ id: 1 }]);
  yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool = ${pool}`;
  assert.equal((yield* Effect.flip(renew(second, ttl)))._tag, "LeaseLost");
  const third = yield* acquire(pool, randomUUID(), ttl);
  assert.equal(third.generation, 3);
  assert.equal((yield* Effect.flip(check(second)))._tag, "LeaseLost");
  yield* release(third);
});

const exerciseRuntime = Effect.gen(function* exercise() {
  const sql = yield* SqlClient.SqlClient;
  const pool = randomUUID();
  let healthy = false;
  const options = {
    pool,
    owner: randomUUID(),
    ttlMs: 30_000,
    renewMs: 1000,
    drainMs: 100,
    recover: check,
    probe: () => Effect.sync(() => healthy),
  };
  const failure = yield* Effect.flip(
    Effect.scoped(
      startRuntime({ ...options, recover: () => Effect.fail("missing") })
    )
  );
  assert.equal(failure, "missing");
  yield* Effect.scoped(
    Effect.gen(function* graceful() {
      const runtime = yield* startRuntime({ ...options, owner: randomUUID() });
      assert.equal(runtime.isStopped(), false);
      assert.equal(yield* runtime.ready, false);
      assert.equal(
        (yield* Effect.flip(runtime.run(Effect.die("unhealthy"))))._tag,
        "LeaseLost"
      );
      healthy = true;
      assert.equal(yield* runtime.run(Effect.succeed(42)), 42);
      yield* runtime.drain;
      yield* runtime.stopped;
      assert.equal(runtime.isStopped(), true);
      assert.equal(yield* runtime.ready, false);
    })
  );
  yield* Effect.scoped(
    Effect.gen(function* forced() {
      const runtime = yield* startRuntime({ ...options, owner: randomUUID() });
      const started = yield* Deferred.make<undefined>();
      const stream = yield* Effect.forkChild(
        Effect.flip(
          runtime.run(
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never)
            )
          )
        )
      );
      yield* Deferred.await(started);
      yield* runtime.drain;
      assert.equal((yield* Fiber.join(stream))._tag, "LeaseLost");
      assert.equal(yield* runtime.ready, false);
    })
  );
  yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool = ${pool}`;
  yield* Effect.scoped(
    Effect.gen(function* lost() {
      const runtime = yield* startRuntime({ ...options, owner: randomUUID() });
      assert.equal(yield* runtime.ready, true);
      yield* sql`UPDATE pool_leases SET expires_at = clock_timestamp() WHERE pool = ${pool}`;
      const next = yield* acquire(pool, randomUUID(), 30_000);
      yield* runtime.stopped.pipe(Effect.timeout(5000));
      assert.equal(yield* runtime.ready, false);
      assert.equal(
        (yield* Effect.flip(runtime.run(Effect.die("stale"))))._tag,
        "LeaseLost"
      );
      yield* check(next);
    })
  );
});

const uncertainWrite = (mode: "scope" | "drain" | "renewal", id: number) =>
  Effect.gen(function* loseAcknowledgement() {
    const sql = yield* SqlClient.SqlClient;
    const pool = randomUUID();
    const token = yield* Effect.scoped(
      Effect.gen(function* owner() {
        const runtime = yield* startRuntime({
          pool,
          owner: randomUUID(),
          ttlMs: 30_000,
          renewMs: 1000,
          drainMs: 15_000,
          recover: check,
          probe: () => Effect.succeed(true),
        });
        const written = yield* Deferred.make<undefined>();
        const missing = yield* Deferred.make<undefined>();
        // The database committed but the caller never got its acknowledgement.
        const write = yield* Effect.forkChild(
          runtime
            .run(
              sql`INSERT INTO effects VALUES (${id})`.pipe(
                Effect.andThen(Deferred.succeed(written, undefined)),
                Effect.andThen(Deferred.await(missing)),
                Effect.andThen(Effect.fail("unknown")),
                Effect.onError(() => runtime.fault)
              )
            )
            .pipe(Effect.flip)
        );
        yield* Deferred.await(written).pipe(Effect.timeout(5000));
        const loseReply = Effect.gen(function* failWrite() {
          assert.equal(runtime.isStopped(), false);
          yield* Deferred.succeed(missing, undefined);
          yield* Fiber.join(write);
          assert.equal(runtime.isStopped(), true);
        });
        if (mode === "drain") {
          const drain = yield* Effect.forkChild(runtime.drain);
          yield* waitFor(
            "closed admission",
            runtime.ready.pipe(Effect.map((open) => !open)),
            { within: 5000 }
          );
          yield* loseReply;
          yield* Fiber.join(drain);
        } else if (mode === "renewal") {
          // Keep the renewal behind our row lock until the caller faults.
          // PostgreSQL may still commit the renewal after we unlock.
          yield* sql.withTransaction(
            Effect.gen(function* holdLease() {
              yield* check(runtime.token);
              const blocked = sql`
                SELECT 1 FROM pg_locks WHERE NOT granted
                AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`;
              yield* waitFor(
                "blocked heartbeat",
                blocked.pipe(
                  Effect.map((rows) => rows.length > 0),
                  Effect.orDie
                ),
                { within: 5000 }
              );
              yield* loseReply;
            })
          );
        } else {
          yield* loseReply;
        }
        yield* runtime.stopped;
        assert.equal(yield* runtime.ready, false);
        assert.equal(
          (yield* Effect.flip(runtime.run(Effect.die("closed"))))._tag,
          "LeaseLost"
        );
        yield* runtime.fault;
        return runtime.token;
      })
    );
    yield* check(token);
    assert.equal(
      (yield* Effect.flip(acquire(pool, randomUUID(), 30_000)))._tag,
      "LeaseLost"
    );
    assert.deepEqual(yield* sql`SELECT id FROM effects WHERE id = ${id}`, [
      { id },
    ]);
  });

await Effect.runPromise(
  Effect.all([
    verify,
    exerciseRuntime,
    uncertainWrite("scope", 4),
    uncertainWrite("drain", 5),
    uncertainWrite("renewal", 6),
  ]).pipe(Effect.provide(pg))
);
