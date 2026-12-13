// A person's pace: a floor no setting lowers, and turns that outlive a restart of the worker.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer } from "effect";
import { memoryState, testLayer } from "iii-effect";

import { FLOOR_MS, Pace, pace } from "../src/pace.ts";

const onEngine = async <A, E>(
  effect: Effect.Effect<A, E, Pace>,
  state = memoryState()
) =>
  await Effect.runPromise(
    Effect.result(effect).pipe(
      Effect.provide(
        pace.pipe(
          Layer.provideMerge(testLayer({ name: "web-sessions", state }))
        )
      )
    )
  );

await test("faster than a person: a turn that would wait too long fails with TooFast", async () => {
  const result = await onEngine(
    Effect.gen(function* turns() {
      const p = yield* Pace;
      yield* p.turn("stand-in", "personal", 5000, 0);
      // Another account is not held up by this one.
      yield* p.turn("stand-in", "work", 5000, 0);
      return yield* Effect.flip(p.turn("stand-in", "personal", 5000, 0));
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "TooFast");
  assert.ok(result.success.retry_after_ms > 4000);
});

await test("no setting goes below the floor: a gap of nothing still waits a second", async () => {
  const result = await onEngine(
    Effect.gen(function* turns() {
      const p = yield* Pace;
      yield* p.turn("stand-in", "personal", 0, 0);
      return yield* Effect.flip(p.turn("stand-in", "personal", 0, 0));
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "TooFast");
  assert.ok(result.success.retry_after_ms > FLOOR_MS / 2);
});

await test("the next turn outlives a restart: a new worker waits for it", async () => {
  const state = memoryState();
  await onEngine(
    Effect.gen(function* first() {
      const p = yield* Pace;
      yield* p.turn("stand-in", "personal", 5000, 0);
    }),
    state
  );
  // A new layer on the same state: the worker started again.
  const result = await onEngine(
    Effect.gen(function* again() {
      const p = yield* Pace;
      return yield* Effect.flip(p.turn("stand-in", "personal", 5000, 0));
    }),
    state
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success._tag, "TooFast");
  assert.ok(result.success.retry_after_ms > 4000);
});
