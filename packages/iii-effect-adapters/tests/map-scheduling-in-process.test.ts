// Schedule, Effect.retry and Effect.sleep in a served worker, with no engine: a retry policy lives
// and dies with its invocation, and neither a Schedule nor a sleep outlives the worker's process.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Layer, Schedule, Schema, Scope } from "effect";
import type { Context } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  memoryState,
  serve,
} from "iii-effect";
import type { IIIWorker, MemoryState } from "iii-effect";

import { advanceUntil, testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

class Flaky extends Schema.TaggedError<Flaky>()("Flaky", {
  attempt: Schema.Int,
}) {}

const fetchRates = defineFunction({
  description: "Fails every time; retried four times with exponential backoff.",
  error: Flaky,
  id: "map::fetch-rates",
  input: Schema.Struct({}),
  output: Schema.Struct({ attempts: Schema.Int }),
});

const remind = defineFunction({
  description: "Sleeps an hour, then answers.",
  id: "map::remind",
  input: Schema.Struct({}),
  output: Schema.Struct({ woke: Schema.Boolean }),
});

const pendingSleeps = TestClock.testClockWith((clock) =>
  Effect.succeed(clock.stateUnsafe().sleeps.length)
);

/** A test worker on `state` that records the id of every call it sends: what it could have saved. */
const recording = (state: MemoryState, sent: string[]) =>
  testWorker({
    intercept: (made, proceed) =>
      Effect.suspend(() => {
        sent.push(made.functionId);
        return proceed;
      }),
    state,
  });

/** Builds `layer` into a scope of its own, so the test closes it the way a stopped process does. */
const start = <A>(layer: Layer.Layer<A>) =>
  Effect.gen(function* startWorker() {
    const scope = yield* Scope.make();
    const context: Context.Context<A> = yield* Layer.buildWithScope(
      layer,
      scope
    );
    return { context, scope };
  });

await test("a retry inside an invocation ends with it: the caller gets the typed failure, and the next call starts again", async () => {
  const attempts: number[] = [];
  const events: WideEvent[] = [];
  let attempt = 0;
  const worker = serve(
    implement(fetchRates, () =>
      Effect.suspend(() => {
        attempt += 1;
        attempts.push(attempt);
        return Effect.fail(new Flaky({ attempt }));
      }).pipe(
        Effect.retry(
          Schedule.max([Schedule.exponential("1 second"), Schedule.recurs(4)])
        ),
        Effect.ensuring(
          Effect.sync(() => {
            attempt = 0;
          })
        )
      )
    )
  ).pipe(
    Layer.provideMerge(
      testWorker({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const failures = await Effect.runPromise(
    Effect.gen(function* twoCalls() {
      const outcomes: unknown[] = [];
      for (const _ of [1, 2]) {
        const fiber = yield* Effect.forkChild(
          Effect.flip(call(fetchRates, {}))
        );
        // 1 s, 2 s, 4 s, 8 s between the five attempts.
        for (const wait of [1, 2, 4, 8]) {
          yield* until(
            "the handler waits for its next attempt",
            pendingSleeps.pipe(Effect.map((count) => count > 0))
          );
          yield* TestClock.adjust(`${wait} seconds`);
        }
        outcomes.push(yield* Fiber.join(fiber));
      }
      return outcomes;
    }).pipe(Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer()))))
  );
  // Five attempts per call, counted from one each time: nothing of the first call's policy is left.
  assert.deepEqual(attempts, [1, 2, 3, 4, 5, 1, 2, 3, 4, 5]);
  for (const failure of failures) {
    assert.ok(failure instanceof Flaky, String(failure));
    assert.equal(failure.attempt, 5);
  }
  // One wide event per call, not per attempt, and each says the call failed.
  const own = events.filter((event) => event.action === fetchRates.id);
  assert.equal(own.length, 2);
  assert.ok(
    own.every((event) => event.outcome === "failure"),
    JSON.stringify(own)
  );
});

await test("a repeated Schedule cut off by a stop starts from its first step in the next process, and nothing was saved", async () => {
  const runs: { process: number; at: number }[] = [];
  const state = memoryState();
  const sent: string[] = [];
  // An hourly sweep repeated in a layer, five runs at most, as workers in this repository write one.
  const sweeper = (process: number) =>
    Layer.effectDiscard(
      Effect.forkScoped(
        Effect.repeat(
          Effect.flatMap(
            Effect.clockWith((clock) => clock.currentTimeMillis),
            (at) =>
              Effect.sync(() => {
                runs.push({ at, process });
              })
          ),
          Schedule.max([Schedule.spaced("1 hour"), Schedule.recurs(4)])
        )
      )
    ).pipe(Layer.provideMerge(recording(state, sent)));

  await Effect.runPromise(
    Effect.gen(function* twoProcesses() {
      const first = yield* start(sweeper(1));
      yield* until("the first run", () => runs.length === 1);
      for (const expected of [2, 3]) {
        yield* TestClock.adjust("1 hour");
        yield* until(`run ${expected}`, () => runs.length === expected);
      }
      // Stopped 30 minutes after its third run.
      yield* TestClock.adjust("30 minutes");
      yield* Scope.close(first.scope, Exit.void);
      const second = yield* start(sweeper(2));
      yield* until("the second process's first run", () => runs.length === 4);
      for (const expected of [5, 6, 7, 8]) {
        yield* TestClock.adjust("1 hour");
        yield* until(`run ${expected}`, () => runs.length === expected);
      }
      yield* TestClock.adjust("5 hours");
      yield* Scope.close(second.scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  const hour = 3_600_000;
  // The second process runs at once (2.5 h, not at the 3 h the first would have) and then five
  // times in all: its count started again from zero.
  assert.deepEqual(
    runs.map(({ at, process }) => [process, at / hour]),
    [
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 2.5],
      [2, 3.5],
      [2, 4.5],
      [2, 5.5],
      [2, 6.5],
    ]
  );
  assert.deepEqual(
    sent.filter((id) => id.startsWith("state::")),
    []
  );
});

await test("an Effect.sleep in a handler dies with its worker: the caller is told, and the next worker never wakes it", async () => {
  const woke: number[] = [];
  const state = memoryState();
  const sent: string[] = [];
  const worker = (process: number): Layer.Layer<IIIWorker> =>
    serve(
      implement(remind, () =>
        Effect.sleep("1 hour").pipe(
          Effect.andThen(
            Effect.sync(() => {
              woke.push(process);
              return { woke: true };
            })
          )
        )
      )
    ).pipe(Layer.provideMerge(recording(state, sent)));

  const exit = await Effect.runPromise(
    Effect.gen(function* sleepAcrossARestart() {
      const first = yield* start(worker(1));
      const fiber = yield* Effect.forkDetach(
        Effect.exit(call(remind, {}).pipe(Effect.provideContext(first.context)))
      );
      yield* until(
        "the handler sleeps",
        pendingSleeps.pipe(Effect.map((count) => count > 0))
      );
      yield* TestClock.adjust("30 minutes");
      // The stop waits out the drain's last second on the clock, so the clock moves while it does.
      const stopping = yield* Effect.forkChild(
        Scope.close(first.scope, Exit.void)
      );
      yield* advanceUntil(
        "the first worker stopped",
        () => stopping.pollUnsafe() !== undefined,
        "1 second"
      );
      const answer = yield* Fiber.join(fiber);
      const second = yield* start(worker(2));
      yield* TestClock.adjust("2 hours");
      const stoppingAgain = yield* Effect.forkChild(
        Scope.close(second.scope, Exit.void)
      );
      yield* advanceUntil(
        "the second worker stopped",
        () => stoppingAgain.pollUnsafe() !== undefined,
        "1 second"
      );
      return answer;
    }).pipe(Effect.provide(TestClock.layer()))
  );
  assert.ok(Exit.isFailure(exit), "the call did not fail");
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  assert.ok(
    failure?._tag === "Fail" && failure.error instanceof CallFailed,
    String(exit.cause)
  );
  assert.equal(failure.error.code, "interrupted");
  assert.deepEqual(woke, []);
  // Nothing about the sleep reached the state worker.
  assert.deepEqual(
    sent.filter((id) => id.startsWith("state::")),
    []
  );
  assert.ok(sent.includes(remind.id), sent.join(", "));
});
