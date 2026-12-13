/* oxlint-disable max-classes-per-file -- each shared resource is a service class. */
// Shared resources inside a served worker: `Pool`, `RcRef`, `ScopedRef`, `Resource` and `LayerMap`
// built in the worker's layer are shared by its invocations; built in a handler, released when the
// invocation ends; idle ones are dropped on the clock.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Context,
  Effect,
  Layer,
  LayerMap,
  Pool,
  RcMap,
  RcRef,
  Resource,
  Schema,
  ScopedRef,
} from "effect";
import { TestClock } from "effect/testing";
import { call, defineFunction, implement, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { advanceUntil, testWorker } from "./support/test-worker.ts";
import { until } from "./support/wait.ts";

const use = defineFunction({
  description: "Uses the shared resource; answers which one it got.",
  id: "resources::use",
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Struct({ id: Schema.Int }),
});

const swap = defineFunction({
  description: "Replaces the shared resource.",
  id: "resources::swap",
  input: Schema.Struct({}),
  output: Schema.Struct({ id: Schema.Int }),
});

/** Numbered acquisitions and their releases. */
const tally = () => {
  const stats = { acquired: 0, inUse: 0, peak: 0, released: 0 };
  const acquire = Effect.acquireRelease(
    Effect.sync(() => {
      stats.acquired += 1;
      return { id: stats.acquired };
    }),
    () =>
      Effect.sync(() => {
        stats.released += 1;
      })
  );
  return { acquire, stats };
};

const run = async <A, E>(
  worker: Layer.Layer<IIIWorker, unknown>,
  program: Effect.Effect<A, E, IIIWorker>
) =>
  await Effect.runPromise(
    program.pipe(
      Effect.provide(worker.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );

class Items extends Context.Service<
  Items,
  Pool.Pool<{ readonly id: number }>
>()("in-process/Items") {}

await test("a Pool in the worker's layer is shared: 20 concurrent invocations never hold more than its size", async () => {
  const { acquire, stats } = tally();
  const worker = serve(
    implement(use, () =>
      Effect.gen(function* borrow() {
        const item = yield* Pool.get(yield* Items);
        stats.inUse += 1;
        stats.peak = Math.max(stats.peak, stats.inUse);
        yield* Effect.yieldNow;
        stats.inUse -= 1;
        return item;
      })
    )
  ).pipe(
    Layer.provide(Layer.effect(Items, Pool.make({ acquire, size: 2 }))),
    Layer.provideMerge(testWorker())
  );
  await run(
    worker,
    Effect.all(
      Array.from({ length: 20 }, () => call(use, { key: "a" })),
      { concurrency: "unbounded" }
    )
  );
  assert.equal(stats.acquired, 2);
  assert.equal(stats.peak, 2);
  assert.equal(stats.released, 2, "released when the worker closed");
});

await test("a Pool made inside a handler is released when its invocation ends", async () => {
  const { acquire, stats } = tally();
  const worker = serve(
    implement(use, () =>
      Effect.flatMap(Pool.make({ acquire, size: 1 }), Pool.get)
    )
  ).pipe(Layer.provideMerge(testWorker()));
  await run(
    worker,
    Effect.gen(function* twice() {
      yield* call(use, { key: "a" });
      assert.equal(stats.released, 1, "released before the call answered");
      yield* call(use, { key: "a" });
    })
  );
  assert.deepEqual([stats.acquired, stats.released], [2, 2]);
});

class Shared extends Context.Service<
  Shared,
  RcRef.RcRef<{ readonly id: number }>
>()("in-process/Shared") {}

await test("an RcRef in the worker's layer is shared while used and released after it is idle", async () => {
  const { acquire, stats } = tally();
  const worker = serve(
    implement(use, () =>
      Effect.gen(function* fromRef() {
        const { id } = yield* RcRef.get(yield* Shared);
        return { id };
      })
    )
  ).pipe(
    Layer.provide(
      Layer.effect(Shared, RcRef.make({ acquire, idleTimeToLive: "1 minute" }))
    ),
    Layer.provideMerge(testWorker())
  );
  await run(
    worker,
    Effect.gen(function* idle() {
      const [first, second] = yield* Effect.all([
        call(use, { key: "a" }),
        call(use, { key: "a" }),
      ]);
      assert.deepEqual([first, second], [{ id: 1 }, { id: 1 }]);
      assert.equal(stats.released, 0, "kept between invocations");
      yield* advanceUntil(
        "the idle RcRef released",
        () => stats.released === 1,
        "10 seconds"
      );
      const third = yield* call(use, { key: "a" });
      assert.deepEqual(third, { id: 2 });
    })
  );
});

class Current extends Context.Service<
  Current,
  {
    readonly ref: ScopedRef.ScopedRef<{ readonly id: number }>;
    readonly resource: Resource.Resource<{ readonly id: number }>;
  }
>()("in-process/Current") {}

await test("a ScopedRef set and a Resource refreshed by one invocation are what the next one sees", async () => {
  const scoped = tally();
  const manual = tally();
  const worker = serve(
    implement(use, () =>
      Effect.gen(function* both() {
        const { ref, resource } = yield* Current;
        const a = yield* ScopedRef.get(ref);
        const b = yield* Resource.get(resource);
        return { id: a.id * 10 + b.id };
      })
    ),
    implement(swap, () =>
      Effect.gen(function* replace() {
        const { ref, resource } = yield* Current;
        yield* ScopedRef.set(ref, scoped.acquire);
        yield* Resource.refresh(resource);
        return { id: 0 };
      })
    )
  ).pipe(
    Layer.provide(
      Layer.effect(
        Current,
        Effect.all({
          ref: ScopedRef.fromAcquire(scoped.acquire),
          resource: Resource.manual(manual.acquire),
        })
      )
    ),
    Layer.provideMerge(testWorker())
  );
  await run(
    worker,
    Effect.gen(function* swapping() {
      assert.deepEqual(yield* call(use, { key: "a" }), { id: 11 });
      yield* call(swap, {});
      assert.equal(scoped.stats.released, 1, "the old value released on set");
      assert.deepEqual(yield* call(use, { key: "a" }), { id: 22 });
    })
  );
  // The ScopedRef's current value goes with the worker. A Resource does not release what it
  // acquired: it holds values, not scoped resources.
  assert.equal(scoped.stats.released, 2);
});

class Account extends Context.Service<Account, { readonly id: number }>()(
  "in-process/Account"
) {}

class Accounts extends Context.Service<
  Accounts,
  LayerMap.LayerMap<string, Account>
>()("in-process/Accounts") {}

await test("LayerMap builds one resource per account on first use and drops it when idle", async () => {
  const { acquire, stats } = tally();
  const built: string[] = [];
  // The worker's LayerMap, to look into from the test.
  const kept: { map?: LayerMap.LayerMap<string, Account> } = {};
  const worker = serve(
    implement(use, ({ key }) =>
      Effect.gen(function* forAccount() {
        const accounts = yield* Accounts;
        const { id } = yield* Account.pipe(Effect.provide(accounts.get(key)));
        return { id };
      })
    )
  ).pipe(
    Layer.provide(
      Layer.effect(
        Accounts,
        LayerMap.make(
          (key: string) =>
            Layer.effect(
              Account,
              Effect.tap(acquire, () =>
                Effect.sync(() => {
                  built.push(key);
                })
              )
            ),
          { idleTimeToLive: "1 minute" }
        ).pipe(
          Effect.tap((made) =>
            Effect.sync(() => {
              kept.map = made;
            })
          )
        )
      )
    ),
    Layer.provideMerge(testWorker())
  );
  await run(
    worker,
    Effect.gen(function* accounts() {
      const a1 = yield* call(use, { key: "a" });
      yield* call(use, { key: "b" });
      const a2 = yield* call(use, { key: "a" });
      assert.deepEqual(a1, a2, "one resource per account while in use");
      assert.deepEqual(built, ["a", "b"]);
      yield* advanceUntil(
        "both idle accounts dropped",
        () => stats.released === 2,
        "10 seconds"
      );
      yield* until(
        "no account kept",
        kept.map === undefined
          ? Effect.succeed(false)
          : Effect.map(
              RcMap.keys(kept.map.rcMap),
              (keys) => [...keys].length === 0
            )
      );
      yield* call(use, { key: "a" });
      assert.deepEqual(built, ["a", "b", "a"], "built again after the drop");
    })
  );
});
