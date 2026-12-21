import assert from "node:assert/strict";

import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { fairQueue } from "../src/routing/queue.ts";
import { shareInventory } from "../src/routing/router.ts";
import { guarded } from "../src/routing/store.ts";
import type { Principal } from "../src/routing/types.ts";

const notReady = () => false;

const who: Principal = {
  caller: "one",
  credential: "key",
  team: "a",
  admin: false,
  entitlements: [],
  maxConcurrent: 5,
  expiresAt: 100_000,
};

test("a new read cannot take a turn from ready callers while their callbacks are paused", async () => {
  await Effect.runPromise(
    Effect.gen(function* handoff() {
      const queue = fairQueue(5, 5000);
      const first = yield* Deferred.make<undefined>();
      const next = yield* Deferred.make<undefined>();
      const resume = yield* Deferred.make<undefined>();
      const paused = yield* Deferred.make<undefined>();
      let reads = 0;
      const shared = shareInventory(
        Effect.gen(function* source() {
          reads += 1;
          yield* Deferred.await(reads === 1 ? first : next);
          return [];
        })
      );
      const order: number[] = [];
      const submit = (id: number, team = "a") => {
        let eligible = notReady;
        return Effect.forkChild(
          queue(
            { ...who, team },
            Effect.sync(() => {
              order.push(id);
            }),
            undefined,
            {
              ready: () => eligible(),
              read: Effect.gen(function* prepare() {
                yield* guarded(
                  shared.join((ready) => {
                    eligible = ready;
                  })
                );
                if (team === "a") {
                  yield* Deferred.succeed(paused, undefined);
                  yield* Deferred.await(resume);
                }
              }),
            }
          ),
          { startImmediately: true }
        );
      };
      const earlier = [yield* submit(0), yield* submit(1), yield* submit(2)];
      yield* Deferred.succeed(first, undefined);
      yield* Deferred.await(paused);
      const late = yield* submit(3, "b");
      assert.equal(reads, 2);
      yield* Deferred.succeed(resume, undefined);
      yield* TestClock.adjust(12_000);
      assert.deepEqual(order, [0, 1, 2]);
      yield* Deferred.succeed(next, undefined);
      for (const task of [...earlier, late]) {
        yield* Fiber.join(task);
      }
      assert.deepEqual(order, [0, 1, 2, 3]);
    }).pipe(Effect.provide(TestClock.layer()))
  );
});

test("an independent reader joins the live observation and only success advances its timestamp", async () => {
  await Effect.runPromise(
    Effect.gen(function* observe() {
      const release = yield* Deferred.make<undefined>();
      let reads = 0;
      const shared = shareInventory(
        Effect.gen(function* source() {
          reads += 1;
          if (reads > 1) {
            return yield* Effect.fail("unavailable");
          }
          yield* Deferred.await(release);
          return [];
        })
      );
      assert.equal(shared.lastSuccessAt(), undefined);
      const before = Date.now();
      const scheduled = yield* Effect.forkChild(shared.read, {
        startImmediately: true,
      });
      let eligible = notReady;
      const waiting = yield* Effect.forkChild(
        shared.join((ready) => {
          eligible = ready;
        }),
        {
          startImmediately: true,
        }
      );
      assert.equal(reads, 1);
      assert.equal(eligible(), false);
      assert.equal(shared.lastSuccessAt(), undefined);
      yield* Deferred.succeed(release, undefined);
      assert.equal(yield* Fiber.join(scheduled), yield* Fiber.join(waiting));
      const at = shared.lastSuccessAt();
      assert.ok(at !== undefined && at >= before && at <= Date.now());
      assert.equal(eligible(), true);
      assert.equal(yield* Effect.isFailure(shared.read), true);
      assert.equal(shared.lastSuccessAt(), at);
      assert.equal(reads, 2);
    })
  );
});

test("leaving a shared read cannot restart it beside its replacement", async () => {
  await Effect.runPromise(
    Effect.gen(function* cancel() {
      const gate = yield* Deferred.make<undefined>();
      let reads = 0;
      let live = 0;
      let peak = 0;
      const shared = shareInventory(
        Effect.gen(function* source() {
          reads += 1;
          live += 1;
          peak = Math.max(peak, live);
          yield* Deferred.await(gate);
          return [];
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              live -= 1;
            })
          )
        )
      );
      const begin = () =>
        Effect.forkChild(shared.read, { startImmediately: true });
      const first = yield* begin();
      const delayed = yield* Effect.forkChild(
        shared.join(() => {
          first.interruptUnsafe();
        }),
        { startImmediately: true }
      );
      yield* Fiber.await(first);
      const concurrent = yield* begin();
      assert.equal(reads, 1);
      yield* Fiber.interrupt(delayed);
      yield* Fiber.interrupt(concurrent);
      assert.equal(live, 0);
      assert.equal(shared.lastSuccessAt(), undefined);
      const replacement = yield* begin();
      assert.equal(reads, 2);
      assert.equal(peak, 1);
      yield* Deferred.succeed(gate, undefined);
      yield* Fiber.join(replacement);
      assert.equal(live, 0);
    })
  );
});
