import assert from "node:assert/strict";
import { getEventListeners } from "node:events";

import { Deferred, Effect, Fiber, Scheduler } from "effect";
import { TestClock } from "effect/testing";
import { maxTeamRequestMs } from "ledger/request-lifetime";
import { test } from "vitest";

import { fairQueue } from "../src/routing/queue.ts";

const principal = {
  team: "a",
  caller: "one",
  credential: "sample",
  maxConcurrent: 1,
  admin: false,
  expiresAt: 10_000_000,
  entitlements: [],
};

test("a transport abort releases only its own wait and preserves rotation and FIFO", async () => {
  await Effect.runPromise(
    Effect.gen(function* rotate() {
      const queue = fairQueue(5, maxTeamRequestMs);
      const start = yield* Deferred.make<undefined>();
      const running = new AbortController();
      const writes: string[] = [];
      const hold = yield* Effect.forkChild(
        queue(
          principal,
          Deferred.await(start).pipe(
            Effect.andThen(() => Effect.sync(() => writes.push("committed")))
          ),
          running.signal
        ).pipe(Effect.uninterruptible),
        { startImmediately: true }
      );
      const join = (
        team: string,
        caller: string,
        id: string,
        signal?: AbortSignal
      ) =>
        Effect.forkChild(
          queue(
            { ...principal, team, caller },
            Effect.sync(() => writes.push(id)),
            signal
          ).pipe(Effect.uninterruptible, Effect.result),
          { startImmediately: true }
        );
      const abort = new AbortController();
      const a = yield* join("a", "one", "a1");
      const cut = yield* join("a", "one", "cut", abort.signal);
      const b = yield* join("b", "three", "b1");
      const c = yield* join("a", "two", "a3");
      const d = yield* join("a", "one", "a2");
      const admitted = new AbortController();
      running.abort();
      abort.abort();
      const e = yield* join("b", "three", "b2", admitted.signal);
      yield* TestClock.adjust(1);
      const released = cut.pollUnsafe() !== undefined;
      const before = [...writes];
      yield* Deferred.succeed(start, undefined);
      yield* Fiber.join(hold);
      assert.equal(getEventListeners(admitted.signal, "abort").length, 0);
      const result = yield* Fiber.join(cut);
      assert.equal(released, true);
      assert.equal(result._tag, "Failure");
      assert.equal(result.failure.reason, "queue_full");
      assert.deepEqual(before, []);
      for (const task of [a, b, c, d, e]) {
        assert.equal((yield* Fiber.join(task))._tag, "Success");
      }
      assert.deepEqual(writes, ["committed", "a1", "b1", "a3", "b2", "a2"]);
      assert.equal(getEventListeners(abort.signal, "abort").length, 0);
      assert.equal(getEventListeners(running.signal, "abort").length, 0);
      const expired = yield* join("a", "one", "expired", abort.signal);
      assert.equal((yield* Fiber.join(expired))._tag, "Failure");
      assert.ok(!writes.includes("expired"));
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test.each(["before", "during"])(
  "aborting %s a wait leaves space for an immediate replacement",
  async (when) => {
    const queue = fairQueue(1, maxTeamRequestMs);
    const start = Deferred.makeUnsafe<undefined>();
    const hold = Effect.runFork(queue(principal, Deferred.await(start)));
    const stop = new AbortController();
    if (when === "before") {
      stop.abort();
    }
    const expired = Effect.runFork(
      queue(principal, Effect.void, stop.signal).pipe(Effect.result)
    );
    stop.abort();
    const replacement = Effect.runFork(
      queue(principal, Effect.succeed(1)).pipe(Effect.result)
    );
    Deferred.doneUnsafe(start, Effect.undefined);
    await Effect.runPromise(Fiber.join(hold));
    const refused = await Effect.runPromise(Fiber.join(expired));
    const served = await Effect.runPromise(Fiber.join(replacement));
    assert.equal(refused._tag, "Failure");
    assert.equal(served._tag, "Success");
  }
);

test("an abort at handoff cannot consume that team's turn", async () => {
  const queue = fairQueue(3, maxTeamRequestMs);
  const start = Deferred.makeUnsafe<undefined>();
  const stop = new AbortController();
  const order: string[] = [];
  // Let the active admission hand off before the cancelled fiber cleans up.
  const scheduler = new Scheduler.MixedScheduler();
  let yielded = false;
  const handoff = {
    executionMode: scheduler.executionMode,
    makeDispatcher: () => scheduler.makeDispatcher(),
    shouldYield: () => {
      if (!stop.signal.aborted || yielded) {
        return false;
      }
      yielded = true;
      return true;
    },
  };
  const hold = Effect.runFork(
    queue(
      principal,
      Deferred.await(start).pipe(
        Effect.andThen(
          Effect.sync(() => {
            stop.abort();
          })
        )
      )
    )
  );
  const join = (team: string, caller: string, signal?: AbortSignal) =>
    Effect.runFork(
      queue(
        { ...principal, team, caller },
        Effect.sync(() => order.push(caller)),
        signal
      ).pipe(Effect.uninterruptible, Effect.result),
      signal ? { scheduler: handoff } : {}
    );
  const cancelled = join("a", "cancelled", stop.signal);
  const next = join("a", "next");
  const other = join("b", "other");
  Deferred.doneUnsafe(start, Effect.undefined);
  await Effect.runPromise(Fiber.join(hold));
  const refused = await Effect.runPromise(Fiber.join(cancelled));
  assert.equal(refused._tag, "Failure");
  await Effect.runPromise(Fiber.join(next));
  await Effect.runPromise(Fiber.join(other));
  assert.equal(yielded, true);
  assert.deepEqual(order, ["next", "other"]);
});

// A queue whose turns take as long as the test says, seen from outside.
const paced = async (
  turnMs: number,
  body: (queue: {
    readonly come: (caller: string, count?: number) => void;
    readonly refused: () => number;
    readonly settle: Effect.Effect<void>;
    readonly turns: (count: number) => Effect.Effect<void>;
    readonly waiting: () => number;
  }) => Effect.Effect<void>
) => {
  await Effect.runPromise(
    Effect.gen(function* runPaced() {
      let clock = 0;
      const queue = fairQueue(128, 5000, () => clock);
      const gates: Deferred.Deferred<undefined>[] = [];
      let refused = 0;
      const hold = Effect.suspend(() => {
        const gate = Deferred.makeUnsafe<undefined>();
        gates.push(gate);
        return Deferred.await(gate);
      });
      const refuse = () =>
        Effect.sync(() => {
          refused += 1;
        });
      const come = (caller: string, count = 1) => {
        const one = queue({ ...principal, caller }, hold).pipe(
          Effect.catch(refuse)
        );
        for (let n = 0; n < count; n += 1) {
          Effect.runFork(one);
        }
      };
      const settle = Effect.promise(async () => {
        const { promise, resolve } = Promise.withResolvers<undefined>();
        setImmediate(() => {
          resolve(undefined);
        });
        await promise;
      });
      const turns = (count: number): Effect.Effect<void> =>
        Effect.gen(function* takeTurns() {
          if (count > 0) {
            clock += turnMs;
            const gate = gates.shift();
            assert.ok(gate);
            yield* Deferred.succeed(gate, undefined);
            yield* settle;
            yield* turns(count - 1);
          }
        });
      yield* body({
        come,
        refused: () => refused,
        settle,
        turns,
        waiting: () => gates.length,
      });
    })
  );
};

test("fifty-six at once are never refused early at the pace that serves them in time", async () => {
  // The last of them has its turn after about four seconds.
  await paced(72, ({ come, refused, settle, turns }) =>
    Effect.gen(function* allAtOnce() {
      come("before", 9);
      yield* settle;
      yield* turns(9);
      come("one", 56);
      yield* settle;
      assert.equal(refused(), 0);
      yield* turns(56);
      assert.equal(refused(), 0);
    })
  );
});

test("whoever cannot get a turn in time hears it at once, and a second person still gets one", async () => {
  await paced(200, ({ come, refused, settle, turns }) =>
    Effect.gen(function* tooSlow() {
      come("before", 9);
      yield* settle;
      yield* turns(9);
      // Five seconds are 25 turns. One runs and 26 wait.
      come("one", 75);
      yield* settle;
      assert.equal(refused(), 75 - 27);
      come("two");
      yield* settle;
      assert.equal(refused(), 75 - 27);
      yield* turns(3);
      assert.equal(refused(), 75 - 27);
    })
  );
});

test("a queue that has seen too few turns refuses nobody early", async () => {
  await paced(5000, ({ come, refused, settle, turns }) =>
    Effect.gen(function* knowsNothing() {
      come("before", 7);
      yield* settle;
      yield* turns(7);
      come("one", 75);
      yield* settle;
      assert.equal(refused(), 0);
    })
  );
});
