// A caller that gives up on a call in flight: interrupted, timed out, or its scope closed. iii has
// no cancel message for a call, so the callee runs to its end, its finalizers run then, and its
// wide event says what it did. Checked in memory and through the SDK client, where the call
// crosses as JSON.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
} from "effect";
import type { WideEvent } from "evlog";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import { wireWorker } from "./across-call-wire.ts";

const hold = defineFunction({
  description: "Runs until the test releases it.",
  id: "test::hold",
  input: Schema.Struct({}),
  output: Schema.Struct({ done: Schema.Boolean }),
});

/** What the callee went through, as the test watches it. */
const probe = () => ({
  finalized: Deferred.makeUnsafe<Exit.Exit<unknown, unknown>>(),
  finished: Deferred.makeUnsafe<undefined>(),
  release: Deferred.makeUnsafe<undefined>(),
  started: Deferred.makeUnsafe<undefined>(),
});
type Probe = ReturnType<typeof probe>;

const holdLive = (seen: Probe) =>
  implement(hold, () =>
    Effect.gen(function* holdHandler() {
      yield* Effect.addFinalizer((exit) =>
        Deferred.succeed(seen.finalized, exit)
      );
      yield* Deferred.succeed(seen.started, undefined);
      yield* Deferred.await(seen.release);
      yield* Deferred.succeed(seen.finished, undefined);
      return { done: true };
    })
  );

interface Worker {
  readonly layer: Layer.Layer<IIIWorker>;
  readonly events: WideEvent[];
}

const inMemory = (): Worker => {
  const events: WideEvent[] = [];
  return {
    events,
    layer: testLayer({
      onEvent: (event) => {
        events.push(event);
      },
    }),
  };
};

const workers: readonly (readonly [string, () => Worker])[] = [
  ["in memory", inMemory],
  ["through the SDK client", wireWorker],
];

/** How a caller gives up on a call it started: each returns the caller's exit. */
const ways = {
  "Effect.timeout": (seen: Probe) =>
    Effect.gen(function* timeOut() {
      return yield* Effect.exit(
        call(hold, {}).pipe(Effect.timeout("20 millis"))
      );
    }).pipe(Effect.ensuring(Deferred.await(seen.started))),
  "Fiber.interrupt": (seen: Probe) =>
    Effect.gen(function* interruptCaller() {
      const caller = yield* Effect.forkChild(call(hold, {}));
      yield* Deferred.await(seen.started);
      yield* Fiber.interrupt(caller);
      return yield* Fiber.await(caller);
    }),
  "a closing scope": (seen: Probe) =>
    Effect.gen(function* closeCallerScope() {
      const scope = yield* Scope.make();
      const caller = yield* Effect.forkIn(call(hold, {}), scope);
      yield* Deferred.await(seen.started);
      yield* Scope.close(scope, Exit.void);
      return yield* Fiber.await(caller);
    }),
} satisfies Record<
  string,
  (seen: Probe) => Effect.Effect<Exit.Exit<unknown, unknown>, never, IIIWorker>
>;

for (const [where, make] of workers) {
  for (const [how, giveUp] of Object.entries(ways)) {
    // oxlint-disable-next-line no-await-in-loop -- node:test runs top-level tests one after another
    await test(`${where}: a caller that gives up by ${how} gets its own exit; the callee runs to its end`, async () => {
      const seen = probe();
      const worker = make();
      const program = Effect.gen(function* giveUpOnCall() {
        const exit = yield* giveUp(seen);
        // The caller has its exit and the callee is still running: nothing told it to stop.
        const finishedEarly = yield* Deferred.isDone(seen.finished);
        const finalizedEarly = yield* Deferred.isDone(seen.finalized);
        yield* Deferred.succeed(seen.release, undefined);
        const calleeExit = yield* Deferred.await(seen.finalized);
        yield* waitFor(
          "the callee's wide event",
          () => worker.events.length > 0
        );
        return { calleeExit, exit, finalizedEarly, finishedEarly };
      }).pipe(
        Effect.provide(
          serve(holdLive(seen)).pipe(Layer.provideMerge(worker.layer))
        )
      );
      const { calleeExit, exit, finalizedEarly, finishedEarly } =
        await Effect.runPromise(program);
      assert.ok(Exit.isFailure(exit));
      if (how === "Effect.timeout") {
        assert.ok(Cause.isTimeoutError(Cause.squash(exit.cause)));
      } else {
        assert.ok(Cause.hasInterruptsOnly(exit.cause));
      }
      assert.equal(finishedEarly, false);
      assert.equal(finalizedEarly, false);
      // Its finalizer ran when it ended by itself, with its own success.
      assert.ok(Exit.isSuccess(calleeExit));
      assert.equal(worker.events.length, 1);
      assert.equal(worker.events[0]?.outcome, "success");
    });
  }
}

await test("in memory: a call's own timeout fails it with CallFailed TIMEOUT; the callee runs to its end", async () => {
  const seen = probe();
  const worker = inMemory();
  const program = Effect.gen(function* callTimeout() {
    const result = yield* Effect.result(
      call(hold, {}, { timeout: "20 millis" })
    );
    yield* Deferred.await(seen.started);
    const finishedEarly = yield* Deferred.isDone(seen.finished);
    yield* Deferred.succeed(seen.release, undefined);
    yield* Deferred.await(seen.finalized);
    yield* waitFor("the callee's wide event", () => worker.events.length > 0);
    return { finishedEarly, result };
  }).pipe(
    Effect.provide(serve(holdLive(seen)).pipe(Layer.provideMerge(worker.layer)))
  );
  const { finishedEarly, result } = await Effect.runPromise(program);
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "TIMEOUT");
  assert.equal(finishedEarly, false);
  assert.equal(worker.events[0]?.outcome, "success");
});
