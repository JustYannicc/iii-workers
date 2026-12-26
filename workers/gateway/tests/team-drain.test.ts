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

test("the reserved pass waits for cancellation cleanup and only releases settled work", async () => {
  await Effect.runPromise(
    Effect.gen(function* plannedCut() {
      for (const mode of [
        "settled",
        "external",
        "fault",
        "stuck",
        "failed",
        "slow",
        "pending",
      ]) {
        const started = yield* Deferred.make<undefined>();
        const settling = yield* Deferred.make<undefined>();
        const resume = yield* Deferred.make<undefined>();
        const maintenance = yield* Deferred.make<undefined>();
        const runtime = yield* startRuntime({
          ...options(),
          drainMs: 5000,
          confirmSettled:
            mode === "pending" ? Effect.fail("pending") : Effect.void,
          beforeRelease: Deferred.succeed(maintenance, undefined).pipe(
            Effect.andThen(() => {
              if (mode === "failed") {
                return Effect.fail("failed");
              }
              return mode === "slow" ? Effect.never : Effect.void;
            })
          ),
        });
        const call = yield* Effect.forkChild(
          runtime.run(
            Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Deferred.succeed(settling, undefined).pipe(
                  Effect.andThen(Deferred.await(resume))
                )
              )
            ),
            mode === "external" ? undefined : "settles"
          )
        );
        yield* Deferred.await(started);
        const drain = yield* Effect.forkChild(runtime.drain, {
          startImmediately: true,
        });
        yield* TestClock.adjust(3999);
        assert.equal(yield* Deferred.isDone(settling), false);
        yield* TestClock.adjust(1);
        yield* Deferred.await(settling);
        assert.equal(runtime.fresh(), false);
        assert.equal(runtime.isStopped(), true);
        assert.equal(yield* Deferred.isDone(maintenance), false);
        if (mode === "fault") {
          yield* runtime.fault;
        }
        if (mode !== "stuck") {
          yield* Deferred.succeed(resume, undefined);
          yield* Fiber.await(call);
        }
        if (mode === "slow" || mode === "stuck") {
          yield* TestClock.adjust(799);
          assert.equal(drain.pollUnsafe(), undefined);
          yield* TestClock.adjust(1);
        }
        yield* Fiber.join(drain);
        yield* Deferred.succeed(resume, undefined);
        yield* Fiber.await(call);
        assert.equal(
          yield* Deferred.isDone(maintenance),
          mode !== "fault" && mode !== "stuck"
        );
        assert.equal(
          yield* Effect.isFailure(check(runtime.token)),
          mode === "settled"
        );
      }
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(postgres, TestClock.layer()))
    )
  );
});

test("work before the close keeps admission open and spends the same drain time", async () => {
  await Effect.runPromise(
    Effect.gen(function* closesLate() {
      const finish = yield* Deferred.make<undefined>();
      const started = yield* Deferred.make<undefined>();
      const settling = yield* Deferred.make<undefined>();
      const runtime = yield* startRuntime({
        ...options(),
        drainMs: 5000,
        beforeClose: Deferred.await(finish),
        beforeRelease: Effect.void,
        confirmSettled: Effect.void,
      });
      const drain = yield* Effect.forkChild(runtime.drain, {
        startImmediately: true,
      });
      yield* TestClock.adjust(900);
      const call = yield* Effect.forkChild(
        runtime.run(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(settling, undefined))
          ),
          "settles"
        )
      );
      yield* Deferred.await(started);
      yield* Deferred.succeed(finish, undefined);
      yield* Effect.yieldNow.pipe(
        Effect.andThen(runtime.ready),
        Effect.repeat({ while: (open) => open })
      );
      assert.equal(yield* Effect.isFailure(runtime.run(Effect.void)), true);
      yield* TestClock.adjust(3099);
      assert.equal(yield* Deferred.isDone(settling), false);
      yield* TestClock.adjust(1);
      yield* Deferred.await(settling);
      yield* Fiber.await(call);
      yield* Fiber.join(drain);
      assert.equal(yield* Effect.isFailure(check(runtime.token)), true);
    }).pipe(
      Effect.scoped,
      Effect.provide(Layer.merge(postgres, TestClock.layer()))
    )
  );
});
