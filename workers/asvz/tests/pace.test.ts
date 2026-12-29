// The pace on its own, on the test clock at its real value: requests a full second apart whoever they
// are for, and one member's slow request holding up nobody else.
import assert from "node:assert/strict";

import { Clock, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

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

test("callers at once are sent the real gap apart, whoever they ask for", async () => {
  const times = await run(
    Effect.gen(function* calling() {
      const pace = yield* Pace;
      const callers = yield* Effect.forkChild(
        Effect.all(
          Array.from({ length: 6 }, (_, index) =>
            pace.turn(
              index % 2 === 0 ? "public" : { account: `member-${index}` },
              now
            )
          ),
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

test("the same member's next request waits for a slow one, and the gap after it", async () => {
  const times = await run(
    Effect.gen(function* calling() {
      const pace = yield* Pace;
      const slow = yield* Effect.forkChild(
        pace.turn(
          { account: "work" },
          Effect.sleep("5 seconds").pipe(Effect.andThen(now))
        )
      );
      const next = yield* Effect.forkChild(pace.turn({ account: "work" }, now));
      yield* advance(8000);
      return { ended: yield* Fiber.join(slow), next: yield* Fiber.join(next) };
    })
  );
  assert.equal(times.next - times.ended, GAP_MS);
});

test("a member's slow request holds up neither the timetable nor another member", async () => {
  const sent = await run(
    Effect.gen(function* calling() {
      const pace = yield* Pace;
      const slow = yield* Effect.forkChild(
        pace.turn({ account: "work" }, Effect.sleep("118 seconds"))
      );
      const others = yield* Effect.forkChild(
        Effect.all(
          [pace.turn("public", now), pace.turn({ account: "home" }, now)],
          { concurrency: "unbounded" }
        )
      );
      yield* advance(3 * GAP_MS);
      const times = yield* Fiber.join(others);
      yield* Fiber.interrupt(slow);
      return times;
    })
  );
  assert.deepEqual(sent, [GAP_MS, 2 * GAP_MS]);
});
