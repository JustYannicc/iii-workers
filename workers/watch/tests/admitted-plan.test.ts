import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { admittedPlan } from "../src/monitor-plan.ts";
import { PlanTimeout } from "../src/planning-inputs.ts";
import type { PlanTiming } from "../src/planning-pressure.ts";
import { readSlot } from "../src/read-slot.ts";

test("only admitted planning counts and only its own deadline spends the full budget", async () => {
  const slot = readSlot();
  const observations: PlanTiming[] = [];
  const observe = (sample: PlanTiming) => {
    observations.push(sample);
  };
  const cutoff = { through: 0, capture: 0 };
  await Effect.runPromise(
    Effect.gen(function* compete() {
      const page = yield* Effect.forkChild(slot.page(Effect.never, "busy"), {
        startImmediately: true,
      });
      const started = yield* Deferred.make<undefined>();
      const tick = yield* Effect.forkChild(
        slot
          .monitor(
            admittedPlan(
              Deferred.succeed(started, undefined).pipe(
                Effect.andThen(Effect.sleep(14_000)),
                Effect.andThen(Effect.fail(new PlanTimeout()))
              ),
              cutoff,
              25_000,
              observe
            )
          )
          .pipe(Effect.flip),
        { startImmediately: true }
      );
      yield* TestClock.adjust(20_000);
      assert.equal(observations.length, 0);
      yield* Fiber.interrupt(page);
      yield* Deferred.await(started);
      yield* TestClock.adjust(14_000);
      assert.equal((yield* Fiber.join(tick))._tag, "PlanTimeout");
      const late = yield* Effect.forkChild(
        admittedPlan(Effect.never, cutoff, 25_000, observe).pipe(Effect.flip),
        { startImmediately: true }
      );
      yield* TestClock.adjust(25_000);
      assert.equal((yield* Fiber.join(late))._tag, "PlanTimeout");
      assert.deepEqual(observations, [
        { elapsed: 14_000, ready: false, deadline: false },
        { elapsed: 25_000, ready: false, deadline: true },
      ]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});
