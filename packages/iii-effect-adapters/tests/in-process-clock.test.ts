// TestClock with a served worker: time a handler spends sleeping or retrying passes when the test
// moves the clock, and what does not follow the test clock.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Layer, Schedule, Schema } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const nap = defineFunction({
  description: "Sleeps an hour, then answers.",
  id: "clock::nap",
  input: Schema.Struct({}),
  output: Schema.Struct({ slept: Schema.Boolean }),
});

class Flaky extends Schema.TaggedError<Flaky>()("Flaky", {
  attempt: Schema.Int,
}) {}

const retried = defineFunction({
  description: "Fails twice, retried every 10 minutes, then answers.",
  error: Flaky,
  id: "clock::retried",
  input: Schema.Struct({}),
  output: Schema.Struct({ attempts: Schema.Int }),
});

/** Whether at least `count` sleeps wait on the test clock of the running test. */
const sleeping = (count: number) =>
  TestClock.testClockWith((clock) =>
    Effect.succeed(clock.stateUnsafe().sleeps.length >= count)
  );

const onTestClock = async <A, E>(
  worker: Layer.Layer<IIIWorker>,
  program: Effect.Effect<A, E, IIIWorker>
) =>
  await Effect.runPromise(
    program.pipe(
      Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );

await test("a served handler that sleeps an hour finishes when TestClock.adjust reaches the hour", async () => {
  const worker = serve(
    implement(nap, () => Effect.as(Effect.sleep("1 hour"), { slept: true }))
  ).pipe(Layer.provideMerge(testWorker()));
  const result = await onTestClock(
    worker,
    Effect.gen(function* napping() {
      const fiber = yield* Effect.forkChild(call(nap, {}));
      yield* until("the handler is asleep", sleeping(1));
      yield* TestClock.adjust("59 minutes");
      assert.equal(fiber.pollUnsafe(), undefined, "awake before the hour");
      yield* TestClock.adjust("1 minute");
      return yield* Fiber.join(fiber);
    })
  );
  assert.deepEqual(result, { slept: true });
});

await test("a Schedule-driven retry inside a handler advances on TestClock", async () => {
  let attempts = 0;
  const worker = serve(
    implement(retried, () =>
      Effect.suspend(() => {
        attempts += 1;
        return attempts < 3
          ? Effect.fail(new Flaky({ attempt: attempts }))
          : Effect.succeed({ attempts });
      }).pipe(
        Effect.retry(
          Schedule.max([Schedule.spaced("10 minutes"), Schedule.recurs(5)])
        )
      )
    )
  ).pipe(Layer.provideMerge(testWorker()));
  const waitsAfter = (attempt: number) =>
    until(
      `attempt ${String(attempt)} waits for its retry`,
      Effect.gen(function* retryWaits() {
        return (yield* sleeping(1)) && attempts === attempt;
      })
    );
  const result = await onTestClock(
    worker,
    Effect.gen(function* retrying() {
      const fiber = yield* Effect.forkChild(call(retried, {}));
      yield* waitsAfter(1);
      yield* TestClock.adjust("10 minutes");
      yield* waitsAfter(2);
      yield* TestClock.adjust("10 minutes");
      return yield* Fiber.join(fiber);
    })
  );
  assert.deepEqual(result, { attempts: 3 });
});

await test("on testLayer a call's timeout follows TestClock (on an engine the SDK's own timer does)", async () => {
  const worker = serve(
    implement(nap, () => Effect.as(Effect.sleep("1 hour"), { slept: true }))
  ).pipe(Layer.provideMerge(testWorker()));
  const exit = await onTestClock(
    worker,
    Effect.gen(function* timingOut() {
      const fiber = yield* Effect.forkChild(
        Effect.exit(call(nap, {}, { timeout: "1 minute" }))
      );
      // The handler's sleep and the call's timeout.
      yield* until("the call and the handler wait on the clock", sleeping(2));
      yield* TestClock.adjust("1 minute");
      const timedOut = yield* Fiber.join(fiber);
      // A caller that gives up does not stop the handler on testLayer, and the worker's shutdown
      // drain polls on the same clock: let the hour pass, or closing the worker waits forever.
      yield* TestClock.adjust("1 hour");
      return timedOut;
    })
  );
  assert.ok(Exit.isFailure(exit));
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(failure?._tag === "Fail" && failure.error instanceof CallFailed);
  assert.equal(failure.error.code, "TIMEOUT");
});
