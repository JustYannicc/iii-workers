// Shutting down while calls run: the grace lets them finish, then they are interrupted cleanly,
// a result that arrives is a result, and the wait has a deadline.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Duration,
  Effect,
  Exit,
  Fiber,
  Layer,
  Schema,
  Scope,
  Stream,
} from "effect";
import type { WideEvent } from "evlog";
import { initLoggerLayer, loggerLayer } from "evlog/effect";

import {
  CallFailed,
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { INTERRUPT_WAIT } from "../src/running.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker } from "../src/service.ts";
import { at } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";

const slow = defineFunction({
  description: "Takes its time; `stubborn` cannot be interrupted.",
  id: "test::slow",
  input: Schema.Struct({ millis: Schema.Int, stubborn: Schema.Boolean }),
  output: Schema.Struct({ done: Schema.Boolean }),
});
const slowLive = implement(slow, ({ millis, stubborn }) => {
  const wait = millis < 0 ? Effect.never : Effect.sleep(millis);
  return Effect.as(stubborn ? Effect.uninterruptible(wait) : wait, {
    done: true,
  });
});

/** Start a slow call, close the worker while it runs, and return what the caller got. */
const closeDuringCall = async (
  millis: number,
  shutdownGrace: number,
  stubborn = false
) => {
  const events: WideEvent[] = [];
  const program = Effect.gen(function* closeWhileRunning() {
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(
      serve(slowLive).pipe(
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
    const caller = yield* call(slow, { millis, stubborn }).pipe(
      Effect.provideContext(context),
      Effect.result,
      Effect.forkChild
    );
    yield* Effect.sleep(20);
    const started = Date.now();
    yield* Scope.close(scope, Exit.void);
    const closedAfter = Date.now() - started;
    return { closedAfter, result: yield* Fiber.join(caller) };
  });
  const { closedAfter, result } = await Effect.runPromise(program);
  return { closedAfter, events, result };
};

await test("shutdown lets a running call finish within the grace", async () => {
  const { events, result } = await closeDuringCall(60, 1000);
  assert.ok(result._tag === "Success");
  assert.equal(events[0]?.outcome, "success");
});

await test("shutdown interrupts a call that outlives the grace: clean failure, one warning event", async () => {
  const { events, result } = await closeDuringCall(60_000, 10);
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "interrupted");
  assert.equal(result.failure.message, "test::slow was interrupted");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.outcome, "interrupted");
  assert.equal(events[0]?.level, "warn");
});

await test("an uninterruptible call that finishes after the grace returns its result", async () => {
  const { events, result } = await closeDuringCall(300, 50, true);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { done: true });
  assert.equal(events[0]?.outcome, "success");
});

await test("an uninterruptible call that never ends does not hold shutdown past the deadline, and has its event", async () => {
  const grace = 50;
  const { closedAfter, events, result } = await closeDuringCall(
    -1,
    grace,
    true
  );
  assert.ok(closedAfter < grace + Duration.toMillis(INTERRUPT_WAIT) + 500);
  assert.ok(result._tag === "Failure" && result.failure instanceof CallFailed);
  assert.equal(result.failure.code, "interrupted");
  assert.equal(events.length, 1);
  assert.equal(events[0]?.outcome, "interrupted");
  assert.equal(events[0]?.level, "warn");
  assert.equal(at(events[0], "iii.abandoned"), true);
  assert.equal(at(events[0], "iii.function"), "test::slow");
});

await test("a call that arrives while the worker shuts down is answered as interrupted, with its event", async () => {
  const sdk = fakeSdk();
  const events: WideEvent[] = [];
  const worker = fromClient(sdk.client, {
    name: "test-worker",
    reconnects: Stream.never,
    shutdownGrace: Duration.millis(200),
  });
  const program = Effect.gen(function* lateCall() {
    const scope = yield* Scope.make();
    yield* Layer.buildWithScope(
      serve(slowLive).pipe(
        Layer.provideMerge(Layer.succeed(IIIWorker, worker)),
        Layer.provideMerge(
          Layer.mergeAll(
            initLoggerLayer({
              drain: ({ event }) => {
                events.push(event);
              },
              silent: true,
            }),
            loggerLayer()
          )
        )
      ),
      scope
    );
    // The engine still holds the handler: a call in flight when the worker started closing.
    const handler = sdk.handlers.get(slow.id);
    assert.ok(handler !== undefined);
    const running = yield* Effect.forkChild(
      Effect.promise(
        async () => await handler({ millis: 100, stubborn: false })
      )
    );
    const closing = yield* Effect.forkChild(Scope.close(scope, Exit.void));
    yield* Effect.sleep(20);
    const late = yield* Effect.promise(async () => {
      try {
        await handler({ millis: 1, stubborn: false });
        return "answered";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    yield* Fiber.join(running);
    yield* Fiber.join(closing);
    return late;
  });
  const late = await Effect.runPromise(program);
  assert.match(late, /"code":"interrupted"/u);
  assert.deepEqual(
    events
      .map((event) => String(event.outcome))
      .toSorted((a, b) => a.localeCompare(b)),
    ["interrupted", "success"]
  );
});
