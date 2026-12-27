import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  arm,
  close,
  persistence,
  phase,
  unresolvedDeadlineMs,
  watched,
} from "../src/team/unresolved.ts";
import type { Unresolved } from "../src/team/unresolved.ts";

// Faults recorded in order, and a clock step that lets detached timers run.
const recorder = () => {
  const faults: Unresolved[] = [];
  const fault = (label: Unresolved) =>
    Effect.sync(() => {
      faults.push(label);
    });
  return { faults, fault };
};
const advance = (ms: number) =>
  TestClock.adjust(ms).pipe(Effect.andThen(Effect.yieldNow));

const run = async (body: Effect.Effect<void>) => {
  await Effect.runPromise(body.pipe(Effect.provide(TestClock.layer())));
};

test("a possibly-writing phase that never returns faults at its deadline, even uninterruptible", async () => {
  await run(
    Effect.gen(function* stalled() {
      const { faults, fault } = recorder();
      const work = yield* Effect.forkDetach(
        watched(fault, "settlement_deadline", "settlement_failed", () =>
          Effect.uninterruptible(Effect.never)
        )
      );
      yield* advance(unresolvedDeadlineMs - 1);
      assert.deepEqual(faults, []);
      yield* advance(1);
      assert.deepEqual(faults, ["settlement_deadline"]);
      assert.equal(work.pollUnsafe(), undefined);
    })
  );
});

test("a phase that ends in time never faults on its deadline; any failure of a write faults", async () => {
  await run(
    Effect.gen(function* settled() {
      const { faults, fault } = recorder();
      yield* watched(
        fault,
        "settlement_deadline",
        "settlement_failed",
        () => Effect.void
      );
      yield* Effect.exit(
        watched(fault, "settlement_deadline", "settlement_failed", () =>
          Effect.fail("lost acknowledgement")
        )
      );
      yield* Effect.exit(
        watched(fault, "settlement_deadline", "settlement_failed", () =>
          Effect.die("defect")
        )
      );
      yield* advance(unresolvedDeadlineMs);
      assert.deepEqual(faults, ["settlement_failed", "settlement_failed"]);
    })
  );
});

test("an admission faults only once begin was entered, whatever the failure", async () => {
  await run(
    Effect.gen(function* admission() {
      const { faults, fault } = recorder();
      const refused = phase();
      yield* Effect.exit(
        Effect.fail("capacity").pipe(
          close(fault, refused, "admission_unknown", () => refused.started)
        )
      );
      assert.deepEqual(faults, []);
      const entered = phase();
      yield* Effect.exit(
        arm(fault, entered, "admission_deadline").pipe(
          Effect.andThen(Effect.fail("unavailable")),
          close(fault, entered, "admission_unknown", () => entered.started)
        )
      );
      yield* Effect.exit(
        Effect.die("defect").pipe(
          close(fault, entered, "admission_unknown", () => entered.started)
        )
      );
      yield* advance(unresolvedDeadlineMs);
      assert.deepEqual(faults, ["admission_unknown", "admission_unknown"]);
    })
  );
});

test("each phase's deadline reads only its own outcome", async () => {
  await run(
    Effect.gen(function* phases() {
      const { faults, fault } = recorder();
      // The first admission commits quickly; a retry starts just before the
      // first deadline and stalls.
      const first = phase();
      yield* arm(fault, first, "admission_deadline").pipe(
        close(fault, first, "admission_unknown", () => first.started)
      );
      yield* advance(unresolvedDeadlineMs - 1);
      const retry = phase();
      const stalled = yield* Effect.forkDetach(
        arm(fault, retry, "retry_deadline").pipe(
          Effect.andThen(Effect.never),
          close(fault, retry, "retry_unknown", () => true)
        )
      );
      yield* Effect.yieldNow;
      yield* advance(1);
      assert.deepEqual(faults, []);
      yield* advance(unresolvedDeadlineMs - 1);
      assert.deepEqual(faults, ["retry_deadline"]);
      yield* Fiber.interrupt(stalled);
    })
  );
});

test("a phase may write again until its deadline, and a proven rollback leaves nothing unknown", async () => {
  await run(
    Effect.gen(function* again() {
      const { faults, fault } = recorder();
      const admission = phase();
      const time = persistence(admission);
      assert.equal(time.open(), false);
      const begin = arm(fault, admission, "admission_deadline");
      yield* begin;
      assert.equal(time.open(), true);
      time.again();
      assert.equal(time.open(), false);
      const refused = Effect.fail("capacity").pipe(
        close(fault, admission, "admission_unknown", () => admission.writing)
      );
      // The second try goes on with the first one's deadline.
      yield* advance(unresolvedDeadlineMs - 1);
      yield* begin;
      assert.equal(time.open(), true);
      yield* advance(1);
      assert.equal(time.open(), false);
      assert.deepEqual(faults, ["admission_deadline"]);
      time.again();
      yield* Effect.exit(refused);
      assert.deepEqual(faults, ["admission_deadline"]);
      yield* Effect.exit(Effect.andThen(begin, refused));
      assert.deepEqual(faults, ["admission_deadline", "admission_unknown"]);
    })
  );
});
