// What Effect's persistence and in-process caches become over iii's state worker, with no engine:
// Persistence expiry is the reader's job, caches and circuit breakers stay in their process, and a
// change across two state keys is two steps another worker can see between.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Cache,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  RcMap,
  Schema,
  TxRef,
} from "effect";
import { CircuitBreaker, Persistable, Persistence } from "effect/persistence";
import { TestClock } from "effect/testing";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
} from "iii-effect";
import type { MemoryState } from "iii-effect";
import { stateGet, stateKeys, stateSwap } from "iii-effect/state";

import { layer as keyValueStore } from "../src/key-value-store.ts";
import { testWorker } from "./support/test-worker.ts";

const SCOPE = "map-storage";

class Rate extends Persistable.Class<{ payload: { readonly pair: string } }>()(
  "Rate",
  { primaryKey: (rate) => `rate/${rate.pair}`, success: Schema.Finite }
) {}

/** A worker on `state` that records the id of every call it sends. */
const recording = (state: MemoryState, sent: string[]) =>
  testWorker({
    intercept: (made, proceed) =>
      Effect.suspend(() => {
        sent.push(made.functionId);
        return proceed;
      }),
    state,
  });

const persistence = (state: MemoryState, sent: string[]) =>
  Persistence.layerKvs.pipe(
    Layer.provide(keyValueStore({ scope: SCOPE })),
    Layer.provideMerge(recording(state, sent))
  );

const raw = (state: MemoryState, key: string) =>
  call(stateGet, { key, scope: SCOPE }).pipe(
    Effect.provide(testWorker({ state }))
  );

await test("Persistence's timeToLive is checked by the reader: state keeps the entry until someone reads it after it expired", async () => {
  const state = memoryState();
  const sent: string[] = [];
  const outcome = await Effect.runPromise(
    Effect.gen(function* expiry() {
      const store = yield* (yield* Persistence.Persistence).make({
        storeId: "rates",
        timeToLive: () => "1 minute",
      });
      yield* store.set(new Rate({ pair: "EURCHF" }), Exit.succeed(0.94));
      yield* store.set(new Rate({ pair: "USDCHF" }), Exit.succeed(0.81));
      const written = yield* raw(state, "rates:rate/EURCHF");
      yield* TestClock.adjust("2 minutes");
      // Expired, and both entries are still in state: nothing removes them on its own.
      const afterExpiry = yield* call(stateKeys, { scope: SCOPE }).pipe(
        Effect.provide(testWorker({ state }))
      );
      sent.length = 0;
      const read = yield* store.get(new Rate({ pair: "EURCHF" }));
      const left = yield* call(stateKeys, { scope: SCOPE }).pipe(
        Effect.provide(testWorker({ state }))
      );
      return { afterExpiry, left, read, sentOnRead: [...sent], written };
    }).pipe(
      Effect.scoped,
      Effect.provide(
        persistence(state, sent).pipe(Layer.provideMerge(TestClock.layer()))
      )
    )
  );
  // The entry is a JSON string holding the encoded exit and its deadline in epoch milliseconds.
  assert.equal(typeof outcome.written, "string");
  const entry: unknown = JSON.parse(String(outcome.written));
  assert.ok(Array.isArray(entry));
  assert.equal(entry[1], 60_000);
  assert.deepEqual(outcome.afterExpiry.keys.toSorted(), [
    "rates:rate/EURCHF",
    "rates:rate/USDCHF",
  ]);
  assert.equal(outcome.read, undefined);
  // The read deleted the expired entry; the one nobody read stays.
  assert.deepEqual(outcome.sentOnRead, ["state::get", "state::delete"]);
  assert.deepEqual(outcome.left.keys, ["rates:rate/USDCHF"]);
});

await test("a Persistence entry with a timeToLive of zero is never written", async () => {
  const state = memoryState();
  const sent: string[] = [];
  await Effect.runPromise(
    Effect.gen(function* zero() {
      const store = yield* (yield* Persistence.Persistence).make({
        storeId: "rates",
        timeToLive: () => 0,
      });
      yield* store.set(new Rate({ pair: "EURCHF" }), Exit.succeed(0.94));
    }).pipe(Effect.scoped, Effect.provide(persistence(state, sent)))
  );
  assert.deepEqual(
    sent.filter((id) => id.startsWith("state::")),
    []
  );
});

const rates = defineFunction({
  description: "Today's rate, from a cache built in the worker's layer.",
  id: "map::rates",
  input: Schema.Struct({}),
  output: Schema.Struct({ lookups: Schema.Int }),
});

interface RatesShape {
  readonly cached: Effect.Effect<number>;
  readonly memo: Effect.Effect<number>;
  readonly pooled: Effect.Effect<number>;
}

const Rates = Context.Service<RatesShape>("map/Rates");

const ratesLayer = Layer.effect(
  Rates,
  Effect.gen(function* buildRates() {
    let lookups = 0;
    const lookup = Effect.sync(() => {
      lookups += 1;
      return lookups;
    });
    const cache = yield* Cache.make({
      capacity: 10,
      lookup: (_: string) => lookup,
      timeToLive: "1 hour",
    });
    const memo = yield* Effect.cachedWithTTL(lookup, "1 hour");
    const pool = yield* RcMap.make({
      idleTimeToLive: "1 hour",
      lookup: (_: string) => lookup,
    });
    return {
      cached: Cache.get(cache, "EURCHF"),
      memo,
      pooled: Effect.scoped(RcMap.get(pool, "EURCHF")),
    };
  })
);

await test("Cache, cachedWithTTL and RcMap are shared by a worker's invocations and by nobody else", async () => {
  const state = memoryState();
  const sent: string[] = [];
  const worker = (kind: "cached" | "memo" | "pooled") =>
    serve(
      implement(rates, () =>
        Effect.flatMap(Effect.service(Rates), (service) =>
          service[kind].pipe(Effect.map((lookups) => ({ lookups })))
        )
      )
    ).pipe(
      Layer.provide(ratesLayer),
      Layer.provideMerge(recording(state, sent))
    );
  for (const kind of ["cached", "memo", "pooled"] as const) {
    // Two processes of one worker: each fills its own cache, so each looks up once.
    const seen = [];
    for (const _ of [1, 2]) {
      // oxlint-disable-next-line no-await-in-loop -- one process after the other, on purpose.
      const process = await Effect.runPromise(
        Effect.gen(function* twoInvocations() {
          const first = yield* call(rates, {});
          const second = yield* call(rates, {});
          return [first.lookups, second.lookups];
        }).pipe(Effect.provide(worker(kind)))
      );
      seen.push(process);
    }
    assert.deepEqual(
      seen,
      [
        [1, 1],
        [1, 1],
      ],
      kind
    );
  }
  assert.deepEqual(
    sent.filter((id) => id.startsWith("state::")),
    []
  );
});

await test("cachedWithTTL in a worker looks up again once its time is up", async () => {
  const lookups = await Effect.runPromise(
    Effect.gen(function* expiring() {
      const { memo } = yield* Effect.service(Rates);
      const first = yield* memo;
      yield* TestClock.adjust("59 minutes");
      const cached = yield* memo;
      yield* TestClock.adjust("2 minutes");
      return [first, cached, yield* memo];
    }).pipe(
      Effect.provide(ratesLayer.pipe(Layer.provideMerge(TestClock.layer())))
    )
  );
  assert.deepEqual(lookups, [1, 1, 2]);
});

const breaker = (store: Layer.Layer<CircuitBreaker.CircuitBreakerStore>) =>
  CircuitBreaker.layer({
    openDuration: "1 minute",
    tripPolicy: CircuitBreaker.consecutive(3),
  }).pipe(Layer.provide(store));

const breakerIn = (context: Context.Context<CircuitBreaker.CircuitBreaker>) =>
  Effect.provideContext(Effect.service(CircuitBreaker.CircuitBreaker), context);

await test("a circuit breaker on Effect's memory store trips in one worker and stays closed in another", async () => {
  const failing = Effect.fail("payments down");
  const states = await Effect.runPromise(
    Effect.gen(function* twoWorkers() {
      const first = yield* Layer.build(
        breaker(CircuitBreaker.layerStoreMemory())
      );
      const second = yield* Layer.build(
        breaker(CircuitBreaker.layerStoreMemory())
      );
      const one = yield* breakerIn(first);
      const two = yield* breakerIn(second);
      for (const _ of [1, 2, 3]) {
        yield* Effect.ignore(one.execute(failing, { key: "payments" }));
      }
      const rejected = yield* Effect.flip(
        one.execute(Effect.succeed("ok"), { key: "payments" })
      );
      return {
        first: (yield* one.state("payments"))._tag,
        rejected: rejected.reason._tag,
        second: (yield* two.state("payments"))._tag,
        secondRuns: yield* two.execute(Effect.succeed("ok"), {
          key: "payments",
        }),
      };
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(states, {
    first: "Open",
    rejected: "CircuitOpen",
    second: "Closed",
    secondRuns: "ok",
  });
});

await test("a transfer across two state keys is two steps: a reader between them sees the amount in neither", async () => {
  const state = memoryState();
  const seenBetween: unknown[] = [];
  const read = (key: string) =>
    call(stateGet, { key, scope: SCOPE }).pipe(
      Effect.provide(testWorker({ state }))
    );
  // Another worker reads both balances right after the first compare-and-set lands.
  const worker = testWorker({
    intercept: (made, proceed) =>
      Effect.tap(proceed, () =>
        made.functionId === stateSwap.id &&
        Predicate.hasProperty(made.payload, "key") &&
        made.payload.key === "alice"
          ? Effect.flatMap(Effect.all([read("alice"), read("bob")]), (both) =>
              Effect.sync(() => {
                seenBetween.push(both);
              })
            )
          : Effect.void
      ),
    state,
  });
  await Effect.runPromise(
    Effect.gen(function* transfer() {
      yield* call(stateSwap, { key: "alice", scope: SCOPE, value: 100 });
      yield* call(stateSwap, { key: "bob", scope: SCOPE, value: 0 });
      seenBetween.length = 0;
      yield* call(stateSwap, {
        expected: 100,
        key: "alice",
        scope: SCOPE,
        value: 70,
      });
      yield* call(stateSwap, {
        expected: 0,
        key: "bob",
        scope: SCOPE,
        value: 30,
      });
    }).pipe(Effect.provide(worker))
  );
  // 70 + 0: thirty are in neither account while the second step is on its way.
  assert.deepEqual(seenBetween, [[70, 0]]);
});

await test("the same transfer between two TxRefs in one process is never seen half done", async () => {
  const seen = await Effect.runPromise(
    Effect.gen(function* inMemory() {
      const alice = yield* TxRef.make(100);
      const bob = yield* TxRef.make(0);
      const totals: number[] = [];
      const reader = yield* Effect.forkChild(
        Effect.forever(
          Effect.tx(Effect.all([TxRef.get(alice), TxRef.get(bob)])).pipe(
            Effect.tap(([a, b]) =>
              Effect.sync(() => {
                totals.push(a + b);
              })
            ),
            Effect.andThen(Effect.yieldNow)
          )
        )
      );
      for (const _ of Array.from({ length: 100 })) {
        yield* Effect.tx(
          Effect.andThen(
            TxRef.update(alice, (a) => a - 1),
            TxRef.update(bob, (b) => b + 1)
          )
        );
        yield* Effect.yieldNow;
      }
      yield* Fiber.interrupt(reader);
      return totals;
    })
  );
  assert.ok(seen.length > 0);
  assert.ok(
    seen.every((total) => total === 100),
    seen.join(", ")
  );
});
