import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { changeCount, shareRead } from "../src/routing/shared-read.ts";

// A check that takes `takes` ms and then answers as `ends` says at that time.
const setup = (takes: number) => {
  let started = 0;
  let cancelled = 0;
  let good = true;
  const changes = changeCount();
  const shared = shareRead(
    Effect.suspend(() => {
      started += 1;
      const id = started;
      return Effect.sleep(takes).pipe(
        Effect.andThen(() =>
          good ? Effect.succeed(id) : Effect.fail("refused" as const)
        ),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            cancelled += 1;
          })
        )
      );
    }),
    { keepMs: 500, changes, joins: false }
  );
  return {
    shared,
    changes,
    started: () => started,
    cancelled: () => cancelled,
    answers: (next: boolean) => {
      good = next;
    },
    ask: Effect.forkChild(Effect.result(shared.read), {
      startImmediately: true,
    }),
  };
};

type Asked = Effect.Success<ReturnType<typeof setup>["ask"]>;

const answer = (fiber: Asked) =>
  Effect.map(Fiber.join(fiber), (result) =>
    result._tag === "Success" ? result.success : result.failure
  );

const run = async <A, E>(body: Effect.Effect<A, E>) =>
  await Effect.runPromise(body.pipe(Effect.provide(TestClock.layer())));

test("an answer serves until 500 ms after its check began, not after it ended", async () => {
  await run(
    Effect.gen(function* ageFromStart() {
      const check = setup(300);
      const first = yield* check.ask;
      yield* TestClock.adjust(300);
      assert.equal(yield* answer(first), 1);
      yield* TestClock.adjust(199);
      assert.equal(yield* answer(yield* check.ask), 1);
      assert.equal(check.started(), 1);
      yield* TestClock.adjust(1);
      const late = yield* check.ask;
      assert.equal(check.started(), 2);
      yield* TestClock.adjust(300);
      assert.equal(yield* answer(late), 2);
    })
  );
});

test("56 at once share one check", async () => {
  await run(
    Effect.gen(function* burst() {
      const check = setup(300);
      const asked = yield* Effect.forEach(
        Array.from({ length: 56 }),
        () => check.ask
      );
      yield* TestClock.adjust(300);
      for (const fiber of asked) {
        assert.equal(yield* answer(fiber), 1);
      }
      assert.equal(check.started(), 1);
    })
  );
});

test("a slow check serves whoever asked before it began, and nobody who came later", async () => {
  await run(
    Effect.gen(function* slowCheck() {
      const check = setup(800);
      const first = yield* check.ask;
      yield* TestClock.adjust(100);
      const later = yield* check.ask;
      assert.equal(check.started(), 1);
      yield* TestClock.adjust(700);
      assert.equal(yield* answer(first), 1);
      assert.equal(later.pollUnsafe(), undefined);
      assert.equal(check.started(), 2);
      yield* TestClock.adjust(800);
      assert.equal(yield* answer(later), 2);
    })
  );
});

test("a failed check refuses only who asked before it began and is never kept", async () => {
  await run(
    Effect.gen(function* failedCheck() {
      const check = setup(100);
      check.answers(false);
      const first = yield* check.ask;
      yield* TestClock.adjust(50);
      const later = yield* Effect.forEach(
        Array.from({ length: 5 }),
        () => check.ask
      );
      yield* TestClock.adjust(50);
      assert.equal(yield* answer(first), "refused");
      assert.equal(check.started(), 2);
      check.answers(true);
      yield* TestClock.adjust(100);
      for (const fiber of later) {
        assert.equal(yield* answer(fiber), 2);
      }
      assert.equal(check.started(), 2);
    })
  );
});

test("a second failure in a row refuses those who waited for it", async () => {
  await run(
    Effect.gen(function* failsTwice() {
      const check = setup(100);
      check.answers(false);
      const first = yield* check.ask;
      yield* TestClock.adjust(50);
      const later = yield* check.ask;
      yield* TestClock.adjust(150);
      assert.equal(yield* answer(first), "refused");
      assert.equal(yield* answer(later), "refused");
      assert.equal(check.started(), 2);
    })
  );
});

test("a failure right after a good answer ends that answer's use", async () => {
  await run(
    Effect.gen(function* goodThenBad() {
      const check = setup(100);
      const first = yield* check.ask;
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(first), 1);
      check.answers(false);
      yield* TestClock.adjust(400);
      const next = yield* check.ask;
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(next), "refused");
      const after = yield* check.ask;
      assert.equal(check.started(), 3);
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(after), "refused");
    })
  );
});

test("a change drops a kept answer at once", async () => {
  await run(
    Effect.gen(function* forgetKept() {
      const check = setup(100);
      const first = yield* check.ask;
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(first), 1);
      check.changes.add();
      const next = yield* check.ask;
      assert.equal(check.started(), 2);
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(next), 2);
    })
  );
});

test("a check already running when something changed serves nobody who asks after it", async () => {
  await run(
    Effect.gen(function* forgetRunning() {
      const check = setup(100);
      const first = yield* check.ask;
      yield* TestClock.adjust(50);
      check.changes.add();
      const after = yield* check.ask;
      yield* TestClock.adjust(50);
      // Whoever asked before it began has no less than a check of their own.
      assert.equal(yield* answer(first), 1);
      assert.equal(after.pollUnsafe(), undefined);
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(after), 2);
    })
  );
});

test("the first caller to leave takes nobody along, the last one ends the check", async () => {
  await run(
    Effect.gen(function* leaving() {
      const check = setup(100);
      const first = yield* check.ask;
      const second = yield* check.ask;
      yield* TestClock.adjust(50);
      yield* Fiber.interrupt(first);
      assert.equal(check.cancelled(), 0);
      yield* TestClock.adjust(50);
      assert.equal(yield* answer(second), 1);
      yield* TestClock.adjust(500);
      const alone = yield* check.ask;
      yield* TestClock.adjust(50);
      yield* Fiber.interrupt(alone);
      assert.equal(check.cancelled(), 1);
      const next = yield* check.ask;
      yield* TestClock.adjust(100);
      assert.equal(yield* answer(next), 3);
    })
  );
});

test("a caller who gives up leaves at once, even while a cancelled check cleans up", async () => {
  await run(
    Effect.gen(function* slowCleanUp() {
      let started = 0;
      const shared = shareRead(
        Effect.suspend(() => {
          started += 1;
          return Effect.never.pipe(
            Effect.onInterrupt(() => Effect.sleep(9000))
          );
        }),
        { keepMs: 500, changes: changeCount(), joins: false }
      );
      const ask = Effect.forkChild(
        shared.read.pipe(Effect.timeoutOption(5000)),
        { startImmediately: true }
      );
      const first = yield* ask;
      yield* TestClock.adjust(5000);
      assert.notEqual(first.pollUnsafe(), undefined);
      const second = yield* ask;
      yield* TestClock.adjust(5000);
      assert.notEqual(second.pollUnsafe(), undefined);
      // Never two at once: the next one waits until the first is gone.
      assert.equal(started, 1);
    })
  );
});
