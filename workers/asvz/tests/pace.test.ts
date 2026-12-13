// The pace on its own, on the test clock at its real value: one request at a time, a full second
// apart from the start and the end of the last.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Clock, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";

import { GAP_MS, Pace, paceLayer } from "../src/pace.ts";

const run = async <A>(program: Effect.Effect<A, never, Pace>) =>
  await Effect.runPromise(
    program.pipe(
      Effect.provide(paceLayer().pipe(Layer.provideMerge(TestClock.layer())))
    )
  );

/** Moves the test clock on in small steps, so fibers that wake and sleep again keep up. */
const advance = (ms: number) =>
  Effect.gen(function* stepping() {
    for (let done = 0; done < ms; done += 50) {
      yield* TestClock.adjust("50 millis");
      yield* Effect.yieldNow;
    }
  });

const now = Clock.currentTimeMillis;

await test("callers at once go one at a time, exactly the real gap apart", async () => {
  const times = await run(
    Effect.gen(function* calling() {
      const pace = yield* Pace;
      const callers = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 6 }, () => pace.turn(now)),
          { concurrency: "unbounded" }
        )
      );
      yield* advance(6 * GAP_MS);
      return yield* Fiber.join(callers);
    })
  );
  const sorted = times.toSorted((a, b) => a - b);
  assert.deepEqual(
    sorted.slice(1).map((at, index) => at - (sorted[index] ?? 0)),
    Array.from({ length: 5 }, () => GAP_MS)
  );
});

await test("the gap counts from the end of a slow request too", async () => {
  const times = await run(
    Effect.gen(function* calling() {
      const pace = yield* Pace;
      const slow = yield* Effect.forkChild(
        pace.turn(Effect.sleep("5 seconds").pipe(Effect.andThen(now)))
      );
      const next = yield* Effect.forkChild(pace.turn(now));
      yield* advance(8000);
      return { ended: yield* Fiber.join(slow), next: yield* Fiber.join(next) };
    })
  );
  assert.equal(times.next - times.ended, GAP_MS);
});
