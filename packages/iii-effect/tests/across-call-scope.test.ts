// Scopes and fibers of an invocation when the worker stops (shutdown.test.ts covers the grace and
// the deadline): a handler's finalizers run before the layers under `serve` close, fibers a
// handler forks end with it unless detached, and under runMain a SIGTERM mid-call ends in the
// same order. What the caller sees is in each.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { test } from "node:test";

import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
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

const work = defineFunction({
  description: "Works until stopped.",
  id: "test::work",
  input: Schema.Struct({}),
  output: Schema.Struct({ traceId: Schema.String }),
});

const outcome = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return Cause.hasInterruptsOnly(exit.cause) ? "interrupted" : "failure";
};

/** Build `functions` on a test worker in a scope of its own, so the test can close it mid-call. */
const open = (
  functions: Layer.Layer<never, never, IIIWorker>,
  events: WideEvent[],
  shutdownGrace = 0
) =>
  Effect.gen(function* openWorker() {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      functions.pipe(
        Layer.provideMerge(
          testLayer({
            onEvent: (event) => {
              events.push(event);
            },
            shutdownGrace,
          })
        )
      ),
      scope
    );
    return { context, scope };
  });

/**
 * Close the worker while a handler waits forever; `synchronously` closes it from the handler's
 * first synchronous run (it wakes the closing fiber before it yields once).
 */
const closeMidCall = async (synchronously: boolean) => {
  const order: string[] = [];
  const started = Deferred.makeUnsafe<undefined>();
  const live = implement(work, () =>
    Effect.gen(function* workHandler() {
      yield* Effect.addFinalizer((exit) =>
        // A slow clean-up: the drain waits for it.
        Effect.sleep("30 millis").pipe(
          Effect.andThen(
            Effect.sync(() => order.push(`handler ${outcome(exit)}`))
          )
        )
      );
      if (!synchronously) {
        yield* Effect.yieldNow;
      }
      yield* Deferred.succeed(started, undefined);
      return yield* Effect.never;
    })
  );
  const below = Layer.effectDiscard(
    Effect.addFinalizer(() => Effect.sync(() => order.push("layer")))
  );
  const events: WideEvent[] = [];
  const result = await Effect.runPromise(
    Effect.gen(function* closeWhileWaiting() {
      const { context, scope } = yield* open(
        serve(live).pipe(Layer.provideMerge(below)),
        events
      );
      const caller = yield* call(work, {}).pipe(
        Effect.provideContext(context),
        Effect.result,
        Effect.forkChild
      );
      yield* Deferred.await(started);
      yield* Scope.close(scope, Exit.void);
      // A caller nobody answers would wait forever: give up, and say so.
      return yield* Fiber.join(caller).pipe(
        Effect.timeoutOption("3 seconds"),
        Effect.map(Option.getOrUndefined)
      );
    })
  );
  return { events, order, result };
};

await test("a worker closed mid-call: the handler's finalizer runs, slow or not, before the layers under serve close", async () => {
  const { events, order, result } = await closeMidCall(false);
  assert.deepEqual(order, ["handler interrupted", "layer"]);
  assert.ok(result?._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "interrupted");
  assert.equal(events[0]?.outcome, "interrupted");
});

await test("a worker closed from a handler's first synchronous run still interrupts that invocation", async () => {
  const { order, result } = await closeMidCall(true);
  assert.deepEqual(order, ["handler interrupted", "layer"]);
  assert.ok(result?._tag === "Failure" && result.failure instanceof CallFailed);
});

await test("fibers a handler forks: forkChild and forkScoped end with the invocation; forkDetach outlives it and the worker's close, in the same trace, its logs on no event", async () => {
  const forked: Fiber.Fiber<unknown, unknown>[] = [];
  const detachedGo = Deferred.makeUnsafe<undefined>();
  const detachedDone = Deferred.makeUnsafe<string>();
  const live = implement(work, () =>
    Effect.gen(function* forking() {
      forked.push(
        yield* Effect.forkChild(Effect.never),
        yield* Effect.forkScoped(Effect.never)
      );
      yield* Effect.forkDetach(
        Effect.gen(function* detached() {
          yield* Deferred.await(detachedGo);
          yield* Effect.log("written after the invocation ended");
          const span = yield* Effect.orDie(Effect.currentSpan);
          yield* Deferred.succeed(detachedDone, span.traceId);
        })
      );
      const span = yield* Effect.orDie(Effect.currentSpan);
      return { traceId: span.traceId };
    })
  );
  const events: WideEvent[] = [];
  const seen = await Effect.runPromise(
    Effect.gen(function* forkAndClose() {
      const { context, scope } = yield* open(serve(live), events);
      const answer = yield* call(work, {}).pipe(Effect.provideContext(context));
      const ended = yield* Effect.all(
        forked.map((fiber) => Fiber.await(fiber))
      );
      yield* waitFor("the wide event", () => events.length > 0);
      // The worker closes at once: nothing waits for the detached fiber.
      yield* Scope.close(scope, Exit.void);
      const runningAfterClose = !(yield* Deferred.isDone(detachedDone));
      yield* Deferred.succeed(detachedGo, undefined);
      const detachedTrace = yield* Deferred.await(detachedDone);
      return { answer, detachedTrace, ended, runningAfterClose };
    }).pipe(Effect.timeout("10 seconds"))
  );
  assert.equal(seen.ended.length, 2);
  for (const exit of seen.ended) {
    assert.ok(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause));
  }
  assert.equal(seen.runningAfterClose, true);
  assert.equal(seen.detachedTrace, seen.answer.traceId);
  assert.equal(events.length, 1);
  assert.ok(
    !JSON.stringify(events).includes("written after the invocation ended")
  );
});

const fixture = path.join(import.meta.dirname, "across-call-main.ts");

/** Run the fixture, send `SIGTERM` once its call is in flight, and return its output lines. */
const stopMidCall = async (mode: "finish" | "cut") => {
  const child = spawn(process.execPath, [fixture, mode], { stdio: "pipe" });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => {
    const before = stdout.includes("ready\n");
    stdout += chunk.toString();
    // One signal: a second one makes runMain exit at once.
    if (!before && stdout.includes("ready\n")) {
      child.kill("SIGTERM");
    }
  });
  await once(child, "exit");
  return {
    code: child.exitCode,
    lines: stdout.split("\n").filter((line) => line !== "" && line !== "ready"),
  };
};

await test("runMain, SIGTERM mid-call within the grace: the call finishes, then its finalizer, the caller's answer, the layers", async () => {
  const { code, lines } = await stopMidCall("finish");
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    "handler finalizer: success",
    "caller: success",
    "layer finalizer",
  ]);
});

await test("runMain, SIGTERM mid-call past the grace: the handler is interrupted, its finalizer runs, the caller gets CallFailed interrupted", async () => {
  const { code, lines } = await stopMidCall("cut");
  assert.equal(code, 0);
  assert.deepEqual(lines, [
    "handler finalizer: interrupted",
    "caller: CallFailed interrupted",
    "layer finalizer",
  ]);
});
