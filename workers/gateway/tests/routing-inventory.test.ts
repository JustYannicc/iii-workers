import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import { test } from "vitest";

import { routerWithStore } from "../src/routing/router.ts";
import { shareRead } from "../src/routing/shared-read.ts";
import { replayStore } from "./routing-shadow.ts";
import { route } from "./team-dispatch-fixture.ts";

const environment = Layer.merge(
  TestClock.layer(),
  sqlLayer().pipe(Layer.provide(testLayer()))
);

const setup = (sharedInventory: boolean, maxQueue: number) =>
  Effect.gen(function* openQueue() {
    yield* TestClock.setTime(route.observedAt);
    const ready = yield* Deferred.make<undefined>();
    const order: number[] = [];
    let reads = 0;
    let blocked = false;
    let current = route;
    const read = Effect.gen(function* readInventory() {
      reads += 1;
      yield* Deferred.await(ready);
      return [{ ...current, maxStreams: 200 }];
    });
    const shared = shareRead(read);
    const options = {
      ...(sharedInventory && { joinInventory: shared.join }),
      inventory: sharedInventory ? shared.read : read,
      key: Redacted.make(randomUUID()),
      pool: "test",
      generation: 1,
      check: Effect.void,
      grantExclusions: Effect.sync(() => (blocked ? [route] : [])),
      maxWaitMs: 5000,
      maxQueue,
      pinMs: 300_000,
      maxAgeMs: 60_000,
    };
    const db = replayStore(options);
    const router = routerWithStore(options, db);
    const submit = (
      id: number,
      team = "a",
      caller = "one",
      signal?: AbortSignal,
      expiresAt = 200_000
    ) => {
      const principal = {
        caller,
        team,
        credential: caller,
        maxConcurrent: 200,
        entitlements: [],
        admin: false,
        expiresAt,
      };
      return router
        .admit(
          {
            principal,
            verify: Effect.succeed(principal),
            model: route.model,
            estimate: { requests: 1 },
            ...(signal && { signal }),
          },
          () =>
            Effect.sync(() => {
              order.push(id);
            })
        )
        .pipe(Effect.result);
    };
    const join = (...args: Parameters<typeof submit>) =>
      Effect.forkChild(submit(...args), { startImmediately: true });
    return {
      db,
      router,
      order,
      join,
      submit,
      reads: () => reads,
      open: Deferred.succeed(ready, undefined),
      block: () => {
        blocked = true;
      },
      replace: (next: typeof route) => {
        current = next;
      },
    };
  });

test.each([false, true])(
  "team rotation and overflow with shared inventory %s",
  async (shared) => {
    await Effect.runPromise(
      Effect.gen(function* fairness() {
        const q = yield* setup(shared, 5);
        const jobs = [
          yield* q.join(0),
          yield* q.join(1),
          yield* q.join(2),
          yield* q.join(3, "a", "two"),
          yield* q.join(4, "b", "three"),
          yield* q.join(5, "b", "three"),
        ];
        const full = yield* q.submit(6);
        assert.equal(full._tag, "Failure");
        assert.equal(full.failure.reason, "queue_full");
        yield* TestClock.adjust(1);
        yield* q.open;
        for (const job of jobs) {
          assert.equal((yield* Fiber.join(job))._tag, "Success");
        }
        assert.deepEqual(q.order, [0, 1, 4, 3, 5, 2]);
        assert.equal(q.reads(), shared ? 1 : 6);
      }).pipe(Effect.provide(environment))
    );
  }
);

test("one reader and 128 waiters fill the queue before inventory answers", async () => {
  await Effect.runPromise(
    Effect.gen(function* burst() {
      const q = yield* setup(true, 128);
      const controller = new AbortController();
      const first = yield* q.join(0);
      const departing = yield* q.join(1, "a", "one", controller.signal);
      const jobs = yield* Effect.forEach(
        Array.from({ length: 127 }, (_, i) => i + 2),
        (id) => q.join(id)
      );
      const overflow = yield* q.submit(129);
      assert.equal(overflow._tag, "Failure");
      assert.equal(overflow.failure.reason, "queue_full");
      yield* TestClock.adjust(6000);
      controller.abort();
      assert.equal((yield* Fiber.join(departing))._tag, "Failure");
      const replacement = yield* q.join(130);
      yield* TestClock.adjust(6000);
      assert.equal(q.reads(), 1);
      assert.deepEqual(q.order, []);
      yield* q.open;
      const results = yield* Effect.forEach(
        [first, ...jobs, replacement],
        (job) => Fiber.join(job)
      );
      // One shared observation has ten requests. The locked state spends each once.
      assert.deepEqual(q.order, [0, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      assert.equal(
        results.filter(
          (r) => r._tag === "Failure" && r.failure.reason === "capacity"
        ).length,
        119
      );
      assert.equal((yield* q.db.current).active.length, 10);
      assert.equal(q.reads(), 1);
    }).pipe(Effect.provide(environment))
  );
});

test("a slow inventory cannot outlive a grant exclusion or a principal", async () => {
  await Effect.runPromise(
    Effect.gen(function* change() {
      const q = yield* setup(true, 2);
      const blocked = yield* q.join(0);
      const expired = yield* q.join(1, "b", "two", undefined, 110_000);
      yield* TestClock.adjust(12_000);
      q.block();
      yield* q.open;
      const a = yield* Fiber.join(blocked);
      const b = yield* Fiber.join(expired);
      assert.equal(a._tag, "Failure");
      assert.equal(a.failure.reason, "capacity");
      assert.equal(b._tag, "Failure");
      assert.equal(b.failure.reason, "forbidden");
      assert.deepEqual(q.order, []);
    }).pipe(Effect.provide(environment))
  );
});

test("an earlier reading cannot reserve over a newer hold or settled debit", async () => {
  await Effect.runPromise(
    Effect.gen(function* stale() {
      const q = yield* setup(true, 2);
      yield* q.open;
      const first = yield* q.submit(0);
      assert.equal(first._tag, "Success");
      q.replace({
        ...route,
        observedAt: route.observedAt - 1,
        windows: route.windows.map((w) => ({
          ...w,
          observedAt: w.observedAt - 1,
        })),
      });
      const active = yield* q.submit(1);
      assert.equal(active._tag, "Failure");
      assert.equal(active.failure.reason, "capacity");
      yield* q.router.finish(first.success, {
        kind: "completed",
        actual: { requests: 1 },
      });
      const settled = yield* q.submit(2);
      assert.equal(settled._tag, "Failure");
      assert.equal(settled.failure.reason, "capacity");
      assert.deepEqual(q.order, [0]);
    }).pipe(Effect.provide(environment))
  );
});
