import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import {
  acquire,
  check,
  fenced,
  lookup,
  release,
  withConfirmation,
} from "iii-effect-adapters/generation";
import { startRuntime, WriterLifetime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { idleProbe } from "../src/team/idle-probe.ts";
import { postgres } from "./team-postgres.ts";

const start = (pauseMs = 10_000) =>
  Effect.gen(function* startWriter() {
    const scheduler = yield* TestClock.make();
    const elapsed = yield* TestClock.make();
    const confirmations: number[] = [];
    const faults: (string | undefined)[] = [];
    const runtime = yield* startRuntime({
      pool: randomUUID(),
      owner: randomUUID(),
      ttlMs: 30_000,
      renewMs: 5000,
      drainMs: 1000,
      pauseMs,
      recover: () => Effect.void,
      probe: () => Effect.succeed(true),
    }).pipe(
      Effect.provideService(Clock.Clock, {
        ...scheduler,
        monotonicTimeNanos: elapsed.monotonicTimeNanos,
        monotonicTimeNanosUnsafe: () => elapsed.monotonicTimeNanosUnsafe(),
      }),
      Effect.provideService(WriterLifetime, {
        confirmed: (remaining) => {
          confirmations.push(remaining);
        },
        fault: (reason) => {
          faults.push(reason);
          confirmations.push(-1);
        },
      })
    );
    return { runtime, scheduler, elapsed, confirmations, faults };
  });

const occupy = Effect.gen(function* occupySingleSession() {
  const sql = yield* SqlClient.SqlClient;
  const held = yield* Deferred.make<undefined>();
  const fiber = yield* Effect.forkChild(
    sql.reserve.pipe(
      Effect.andThen(Deferred.succeed(held, undefined)),
      Effect.andThen(Effect.never),
      Effect.scoped
    )
  );
  yield* Deferred.await(held);
  return Fiber.interrupt(fiber);
});

test.each([0, 10_000])(
  "a missed renewal with tolerance %i closes admission before any retry",
  async (pauseMs) => {
    await Effect.runPromise(
      Effect.gen(function* missed() {
        const { runtime, scheduler, elapsed, confirmations } =
          yield* start(pauseMs);
        const resume = yield* occupy;
        yield* elapsed.adjust(5000);
        yield* scheduler.adjust(5000);
        yield* elapsed.adjust(5000);
        yield* scheduler.adjust(5000);
        assert.equal(runtime.fresh(), false);
        assert.equal(runtime.isStopped(), pauseMs === 0);
        assert.equal(yield* runtime.ready, false);
        assert.ok(yield* Effect.isFailure(runtime.run(Effect.die("admitted"))));
        yield* resume;
        if (pauseMs === 0) {
          assert.deepEqual(confirmations, [25_000, -1]);
          return;
        }
        const { token, waitForConfirmation, confirmation } = runtime;
        assert.ok(waitForConfirmation && confirmation);
        const parked = yield* Effect.forkChild(waitForConfirmation, {
          startImmediately: true,
        });
        assert.equal(Atomics.load(confirmation, 0), 0n);
        assert.equal((yield* lookup(token.pool, token.owner)).generation, 1);
        assert.equal(parked.pollUnsafe(), undefined);
        assert.ok(
          yield* Effect.isFailure(acquire(token.pool, randomUUID(), 30_000))
        );
        yield* scheduler.adjust(250);
        yield* waitFor("same writer renewed", runtime.fresh);
        assert.equal(yield* Fiber.join(parked), true);
        assert.equal(yield* runtime.ready, true);
        assert.ok(Atomics.load(confirmation, 0) > 0n);
        assert.deepEqual(confirmations, [25_000, 25_000]);
        assert.equal(yield* runtime.run(Effect.succeed(42)), 42);
      }).pipe(Effect.scoped, Effect.provide(postgres))
    );
  }
);

test("a scheduled inventory admission timeout cannot permanently stop the writer", async () => {
  await Effect.runPromise(
    Effect.gen(function* inventory() {
      const { runtime, scheduler, confirmations } = yield* start();
      const resume = yield* occupy;
      let reads = 0;
      const idle = yield* Effect.forkChild(
        idleProbe(
          runtime,
          {
            read: Effect.sync(() => {
              reads += 1;
            }),
          },
          () => false,
          { healthy: true },
          new Set()
        ),
        { startImmediately: true }
      );
      yield* scheduler.adjust(5000);
      assert.equal(runtime.fresh(), false);
      assert.equal(runtime.isStopped(), false);
      assert.equal(reads, 0);
      yield* resume;
      yield* scheduler.adjust(250);
      yield* waitFor("scheduled read recovered", runtime.fresh);
      assert.equal(yield* runtime.ready, true);
      assert.equal(confirmations.length, 2);
      yield* Fiber.interrupt(idle);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("late renewals cannot rescue an expired monotonic proof or release parked work", async () => {
  await Effect.runPromise(
    Effect.gen(function* tooLate() {
      const { runtime, scheduler, elapsed, confirmations, faults } =
        yield* start();
      const resume = yield* occupy;
      yield* scheduler.adjust(5000);
      yield* elapsed.adjust(10_000);
      assert.ok(runtime.waitForConfirmation);
      const parked = yield* Effect.forkChild(runtime.waitForConfirmation, {
        startImmediately: true,
      });
      yield* elapsed.adjust(15_000);
      yield* resume;
      yield* runtime.stopped;
      assert.equal(yield* Fiber.join(parked), false);
      assert.equal(runtime.fresh(), false);
      assert.deepEqual(faults, ["freshness_expired"]);
      assert.deepEqual(confirmations, [25_000, -1]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a previously fenced transaction keeps its savepoints, never lends authority to the next transaction", async () => {
  await Effect.runPromise(
    Effect.gen(function* existing() {
      const sql = yield* SqlClient.SqlClient;
      const { runtime, scheduler, elapsed } = yield* start();
      const { token } = runtime;
      yield* sql`CREATE TEMP TABLE samples (n int)`;
      yield* fenced(
        token,
        Effect.gen(function* write() {
          yield* elapsed.adjust(10_000);
          assert.equal(runtime.fresh(), false);
          yield* fenced({ ...token }, sql`INSERT INTO samples VALUES (1)`);
        })
      );
      assert.deepEqual(yield* sql`SELECT n FROM samples`, [{ n: 1 }]);
      const next = yield* Effect.forkChild(
        fenced(token, sql`INSERT INTO samples VALUES (2)`),
        { startImmediately: true }
      );
      assert.equal(next.pollUnsafe(), undefined);
      // Release the sole test connection before renewing.
      yield* Fiber.interrupt(next);
      yield* scheduler.adjust(5000);
      yield* waitFor("transaction allowed after renewal", runtime.fresh);
      yield* fenced(token, sql`INSERT INTO samples VALUES (3)`);
      assert.deepEqual(yield* sql`SELECT n FROM samples ORDER BY n`, [
        { n: 1 },
        { n: 3 },
      ]);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("an open transaction still rolls back on a failed SQL exit fence even if suspension is bypassed", async () => {
  await Effect.runPromise(
    Effect.gen(function* takeover() {
      const sql = yield* SqlClient.SqlClient;
      const { runtime } = yield* start();
      const token = withConfirmation(runtime.token, {
        fresh: () => true,
        wait: Effect.succeed(true),
        fault: runtime.fault,
      });
      yield* sql`CREATE TEMP TABLE samples(n int)`;
      const failed = yield* Effect.isFailure(
        fenced(
          token,
          Effect.gen(function* replace() {
            yield* sql`INSERT INTO samples VALUES(1)`;
            // Another session cannot change the locked row. Force a mismatch
            // inside this transaction to exercise the database exit check.
            yield* sql`UPDATE pool_leases SET generation=generation+1 WHERE pool=${token.pool}`;
          })
        )
      );
      assert.equal(failed, true);
      assert.equal(runtime.isStopped(), true);
      assert.deepEqual(yield* sql`SELECT n FROM samples`, []);
      yield* release(token);
      const other = yield* acquire(token.pool, randomUUID(), 30_000);
      assert.equal(other.generation, 2);
      assert.ok(yield* Effect.isFailure(check(token)));
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("tracked work has no overflow queue and suspension takes no new callers", async () => {
  await Effect.runPromise(
    Effect.gen(function* capacity() {
      const { runtime, elapsed, scheduler } = yield* start();
      const full = yield* Deferred.make<undefined>();
      const releaseCalls = yield* Deferred.make<undefined>();
      let active = 0;
      const work = runtime.run(
        Effect.gen(function* hold() {
          active += 1;
          if (active === 1024) {
            yield* Deferred.succeed(full, undefined);
          }
          yield* Deferred.await(releaseCalls);
        })
      );
      const all = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 1024 }, () => work),
          { concurrency: "unbounded", discard: true }
        )
      );
      yield* Deferred.await(full);
      assert.ok(yield* Effect.isFailure(work));
      yield* elapsed.adjust(10_000);
      yield* Deferred.succeed(releaseCalls, undefined);
      yield* Fiber.join(all);
      assert.ok(yield* Effect.isFailure(work));
      assert.equal(active, 1024);
      yield* scheduler.adjust(5000);
      yield* waitFor("admission reopened", runtime.fresh);
      yield* work;
      assert.equal(active, 1025);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a positive generation mismatch closes admission and releases no parked work", async () => {
  await Effect.runPromise(
    Effect.gen(function* replaced() {
      const { runtime, confirmations, scheduler, elapsed, faults } =
        yield* start();
      const { token, waitForConfirmation } = runtime;
      assert.ok(waitForConfirmation);
      yield* release(token);
      const other = yield* acquire(token.pool, randomUUID(), 30_000);
      assert.equal(other.generation, 2);
      yield* elapsed.adjust(10_000);
      const parked = yield* Effect.forkChild(waitForConfirmation, {
        startImmediately: true,
      });
      yield* scheduler.adjust(5000);
      yield* runtime.stopped;
      assert.equal(yield* Fiber.join(parked), false);
      assert.equal(runtime.fresh(), false);
      assert.deepEqual(confirmations, [25_000, -1]);
      assert.deepEqual(faults, ["lease_lost"]);
      yield* check(other);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});
