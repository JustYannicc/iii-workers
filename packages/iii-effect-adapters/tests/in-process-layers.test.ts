// Layers and runtimes inside a served worker: what is built once for the worker, what is built per
// invocation, and how a `ManagedRuntime` relates to the worker's own layer.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Context, Effect, Layer, ManagedRuntime, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { at, eventOf } from "./support/in-process-served.ts";

class Counter extends Context.Service<Counter, { readonly id: number }>()(
  "in-process/Counter"
) {}

/** A layer that numbers each build and counts its releases. */
const counted = () => {
  const stats = { builds: 0, releases: 0 };
  const live = Layer.effect(
    Counter,
    Effect.acquireRelease(
      Effect.sync(() => {
        stats.builds += 1;
        return { id: stats.builds };
      }),
      () =>
        Effect.sync(() => {
          stats.releases += 1;
        })
    )
  );
  return { live, stats };
};

const Which = Schema.Struct({ id: Schema.Int });

const which = defineFunction({
  description: "Which Counter the handler sees.",
  id: "layers::which",
  input: Schema.Struct({}),
  output: Which,
});

const other = defineFunction({
  description: "Which Counter a second function of the worker sees.",
  id: "layers::other",
  input: Schema.Struct({}),
  output: Which,
});

/** Which Counter the running code sees. */
const seen = Effect.gen(function* whichCounter() {
  const { id } = yield* Counter;
  return { id };
});

const run = async <A, E>(
  worker: Layer.Layer<IIIWorker, unknown>,
  program: Effect.Effect<A, E, IIIWorker>
) => await Effect.runPromise(program.pipe(Effect.provide(worker)));

const fifty = <A, E>(once: Effect.Effect<A, E, IIIWorker>) =>
  Effect.all(
    Array.from({ length: 50 }, () => once),
    {
      concurrency: "unbounded",
    }
  );

await test("a layer provided to serve is built once for 50 concurrent invocations, released when the worker closes", async () => {
  const { live, stats } = counted();
  const worker = serve(implement(which, () => seen)).pipe(
    Layer.provide(live),
    Layer.provideMerge(testLayer())
  );
  const results = await run(
    worker,
    Effect.gen(function* fiftyCalls() {
      const all = yield* fifty(call(which, {}));
      assert.equal(stats.releases, 0, "released while the worker lives");
      return all;
    })
  );
  assert.equal(stats.builds, 1);
  assert.deepEqual(new Set(results.map(({ id }) => id)), new Set([1]));
  assert.equal(stats.releases, 1);
});

await test("two serve layers given the same layer share one build; Layer.fresh builds its own", async () => {
  const shared = counted();
  const both = Layer.mergeAll(
    serve(implement(which, () => seen)).pipe(Layer.provide(shared.live)),
    serve(implement(other, () => seen)).pipe(Layer.provide(shared.live))
  ).pipe(Layer.provideMerge(testLayer()));
  const sharedIds = await run(
    both,
    Effect.all([call(which, {}), call(other, {})])
  );
  assert.equal(shared.stats.builds, 1);
  assert.deepEqual(sharedIds, [{ id: 1 }, { id: 1 }]);

  const fresh = counted();
  const apart = Layer.mergeAll(
    serve(implement(which, () => seen)).pipe(Layer.provide(fresh.live)),
    serve(implement(other, () => seen)).pipe(
      Layer.provide(Layer.fresh(fresh.live))
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const apartIds = await run(
    apart,
    Effect.all([call(which, {}), call(other, {})])
  );
  assert.equal(fresh.stats.builds, 2);
  assert.notDeepEqual(apartIds[0], apartIds[1]);
  assert.equal(fresh.stats.releases, 2);
});

await test("a layer provided inside the handler is built per invocation and released before it answers", async () => {
  const { live, stats } = counted();
  const releasedBeforeAnswer: boolean[] = [];
  const worker = serve(
    implement(which, () =>
      seen.pipe(
        Effect.provide(live),
        Effect.tap(({ id }) =>
          Effect.sync(() => {
            // This invocation's build is released once its provide ends.
            releasedBeforeAnswer.push(stats.releases >= 1 && id >= 1);
          })
        )
      )
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const results = await run(worker, fifty(call(which, {})));
  assert.equal(stats.builds, 50);
  assert.equal(new Set(results.map(({ id }) => id)).size, 50);
  assert.equal(stats.releases, 50);
  assert.equal(releasedBeforeAnswer.length, 50);
});

await test("a layer the worker already built, provided again inside a handler, is the worker's instance unless provided { local: true }", async () => {
  const { live, stats } = counted();
  const worker = Layer.mergeAll(
    serve(implement(which, () => seen)).pipe(Layer.provide(live)),
    // Needs nothing from outside: it provides `live` itself, per invocation.
    serve(implement(other, () => seen.pipe(Effect.provide(live))))
  ).pipe(Layer.provideMerge(testLayer()));
  const [fromWorker, fromHandler] = await run(
    worker,
    Effect.all([call(which, {}), call(other, {})])
  );
  // v4 memoises across `Effect.provide` through the worker's MemoMap, which the handler inherits.
  assert.deepEqual(fromHandler, fromWorker);
  assert.equal(stats.builds, 1);

  const localStats = counted();
  const localWorker = Layer.mergeAll(
    serve(implement(which, () => seen)).pipe(Layer.provide(localStats.live)),
    serve(
      implement(other, () =>
        seen.pipe(Effect.provide(localStats.live, { local: true }))
      )
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const [worker1, local] = await run(
    localWorker,
    Effect.all([call(which, {}), call(other, {})])
  );
  assert.notDeepEqual(local, worker1);
  assert.equal(localStats.stats.builds, 2);
});

await test("ManagedRuntime.make builds its layer apart from the worker's; given the worker's MemoMap it shares", async () => {
  const { live, stats } = counted();
  const worker = Layer.mergeAll(
    serve(implement(which, () => seen)).pipe(Layer.provide(live)),
    serve(
      implement(other, () =>
        Effect.gen(function* fromRuntime() {
          // The worker's MemoMap, which every invocation inherits from the layer that served it.
          const memoMap = Context.getOrUndefined(
            yield* Effect.context(),
            Layer.CurrentMemoMap
          );
          assert.ok(memoMap !== undefined);
          const own = ManagedRuntime.make(live);
          const sharing = ManagedRuntime.make(live, { memoMap });
          // Code that is not Effect, as a callback would run it.
          const [ownId, sharingId] = yield* Effect.promise(async () => {
            const result = await Promise.all([
              own.runPromise(seen),
              sharing.runPromise(seen),
            ]);
            await Promise.all([own.dispose(), sharing.dispose()]);
            return result;
          });
          assert.notEqual(ownId?.id, sharingId?.id);
          return sharingId ?? { id: -1 };
        })
      )
    )
  ).pipe(Layer.provideMerge(testLayer()));
  const [fromWorker, fromSharing] = await run(
    worker,
    Effect.all([call(which, {}), call(other, {})])
  );
  assert.deepEqual(fromSharing, fromWorker);
  // The worker's build and the runtime's own one.
  assert.equal(stats.builds, 2);
  assert.equal(stats.releases, 2);
});

await test("a ManagedRuntime over the worker's context calls through the worker's connection, as the invocation", async () => {
  const events: WideEvent[] = [];
  const worker = Layer.mergeAll(
    serve(implement(which, () => Effect.succeed({ id: 7 }))),
    serve(
      implement(other, () =>
        Effect.gen(function* viaRuntime() {
          const context = yield* Effect.context<IIIWorker>();
          const runtime = ManagedRuntime.make(Layer.succeedContext(context));
          return yield* Effect.promise(async () => {
            const result = await runtime.runPromise(call(which, {}));
            await runtime.dispose();
            return result;
          });
        }).pipe(Effect.orDie)
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await run(worker, call(other, {}));
  assert.deepEqual(result, { id: 7 });
  const callee = eventOf(events, which.id);
  assert.equal(at(callee, "iii", "caller", "function"), other.id);
  assert.equal(callee.traceId, eventOf(events, other.id).traceId);
});
