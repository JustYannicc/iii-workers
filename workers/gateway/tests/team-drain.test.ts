import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { check } from "iii-effect-adapters/generation";
import { startRuntime } from "iii-effect-adapters/pool-runtime";
import { test } from "vitest";

import { postgres } from "./team-postgres.ts";

const options = () => ({
  pool: randomUUID(),
  owner: randomUUID(),
  ttlMs: 60_000,
  renewMs: 10_000,
  drainMs: 1000,
  probe: () => Effect.succeed(true),
  recover: () => Effect.void,
});

const tracked = (beforeRelease?: Effect.Effect<void, unknown>) =>
  Effect.gen(function* hold() {
    const runtime = yield* startRuntime({
      ...options(),
      ...(beforeRelease && { beforeRelease }),
    });
    const started = yield* Deferred.make<undefined>();
    const done = yield* Deferred.make<undefined>();
    const call = yield* Effect.forkChild(
      runtime.run(
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(done))
        )
      )
    );
    yield* Deferred.await(started);
    const drain = yield* Effect.forkChild(runtime.drain, {
      startImmediately: true,
    });
    assert.equal(yield* runtime.ready, false);
    assert.equal(yield* Effect.isFailure(runtime.run(Effect.void)), true);
    yield* check(runtime.token);
    assert.equal(runtime.isStopped(), false);
    const finish = Deferred.succeed(done, undefined).pipe(
      Effect.andThen(Fiber.join(call))
    );
    return { runtime, finish, drain };
  });

test("without maintenance, drain closes admission, waits for the last call, releases and stops", async () => {
  await Effect.runPromise(
    Effect.gen(function* noHook() {
      const { runtime, finish, drain } = yield* tracked();
      assert.equal(drain.pollUnsafe(), undefined);
      yield* finish;
      yield* Fiber.join(drain);
      assert.equal(runtime.isStopped(), true);
      assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("maintenance outcomes cannot prevent release and a second drain cannot repeat the hook", async () => {
  await Effect.runPromise(
    Effect.gen(function* outcomes() {
      for (const outcome of [
        Effect.void,
        Effect.fail("failed"),
        Effect.die("defect"),
        Effect.interrupt,
      ]) {
        let ran = 0;
        const { runtime, finish, drain } = yield* tracked(
          Effect.sync(() => {
            ran += 1;
          }).pipe(Effect.andThen(outcome))
        );
        assert.equal(ran, 0);
        yield* finish;
        yield* Fiber.join(drain);
        yield* runtime.drain;
        assert.equal(ran, 1);
        assert.equal(runtime.isStopped(), true);
        assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
      }
    }).pipe(Effect.scoped, Effect.provide(postgres))
  );
});

test("a stalled hook gets only the remaining drain time, even with slow cancellation cleanup", async () => {
  await Effect.runPromise(
    Effect.gen(function* deadline() {
      const started = yield* Deferred.make<undefined>();
      const unblock = yield* Deferred.make<undefined>();
      const cancelled = yield* Deferred.make<undefined>();
      const { runtime, finish, drain } = yield* tracked(
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Deferred.succeed(cancelled, undefined).pipe(
              Effect.andThen(Deferred.await(unblock))
            )
          )
        )
      );
      yield* TestClock.adjust(800);
      assert.equal(yield* Deferred.isDone(started), false);
      yield* finish;
      yield* Deferred.await(started);
      yield* TestClock.adjust(199);
      yield* check(runtime.token);
      assert.equal(runtime.isStopped(), false);
      assert.equal(yield* Deferred.isDone(cancelled), false);
      yield* TestClock.adjust(1);
      yield* Effect.gen(function* atDeadline() {
        assert.equal(yield* Deferred.isDone(cancelled), true);
        yield* Fiber.join(drain);
        assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
        assert.equal(runtime.isStopped(), true);
      }).pipe(
        Effect.ensuring(Deferred.succeed(unblock, undefined)),
        Effect.onError(() => runtime.fault)
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(postgres, TestClock.layer()))
    )
  );
});

test("a fault or an unfinished call at the deadline skips both maintenance and release", async () => {
  await Effect.runPromise(
    Effect.gen(function* uncertain() {
      for (const fault of [true, false]) {
        let ran = false;
        const { runtime, drain } = yield* tracked(
          Effect.sync(() => {
            ran = true;
          })
        );
        yield* fault ? runtime.fault : TestClock.adjust(1000);
        yield* Fiber.join(drain);
        assert.equal(ran, false);
        assert.equal(runtime.isStopped(), true);
        yield* check(runtime.token);
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(postgres, TestClock.layer()))
    )
  );
});
