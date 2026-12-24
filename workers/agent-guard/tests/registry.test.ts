// How often the guard reads the engine's functions when they change: once for a burst, never two
// reads at a time, and always once more for a change that came during a read.
import assert from "node:assert/strict";

import { Effect, Fiber, Latch, Layer, Ref, Schema, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { store } from "../src/classes.ts";
import { refresh } from "../src/contracts.ts";
import type { Choice, Registry } from "../src/decide.ts";
import { following, refreshLive } from "../src/registry.ts";

const ListedFunction = Schema.Struct({
  function_id: Schema.String,
  namespace: Schema.String,
  worker_name: Schema.String,
});

/**
 * The engine's lists. The guard reads the functions, then the workers, which only it asks for here
 * (serving reads the functions once too): so its reads are counted at the workers, and each waits
 * there for `answer`, as a long list takes long.
 */
const engine = () => {
  const listed = Ref.makeUnsafe<readonly string[]>(["garden::trees::list"]);
  const counts = { most: 0, reads: 0, running: 0 };
  let answer: Effect.Effect<void, CallFailed> = Effect.void;
  return {
    /** From now on each read answers once `effect` is done. */
    answersAfter: (effect: Effect.Effect<void, CallFailed>) => {
      answer = effect;
    },
    counts,
    listed,
    live: [
      implement(
        defineFunction({
          description: "Stand-in for engine::functions::list.",
          id: "engine::functions::list",
          input: Schema.Struct({ include_internal: Schema.Boolean }),
          output: Schema.Struct({ functions: Schema.Array(ListedFunction) }),
        }),
        () =>
          Ref.get(listed).pipe(
            Effect.map((ids) => ({
              functions: ids.map((function_id) => ({
                function_id,
                namespace: "default",
                worker_name: "garden",
              })),
            }))
          )
      ),
      implement(
        defineFunction({
          description: "Stand-in for engine::workers::list.",
          error: Schema.Unknown,
          id: "engine::workers::list",
          input: Schema.Struct({}),
          output: Schema.Struct({
            workers: Schema.Array(
              Schema.Struct({ name: Schema.String, version: Schema.String })
            ),
          }),
        }),
        () =>
          Effect.suspend(() => {
            counts.reads += 1;
            counts.running += 1;
            counts.most = Math.max(counts.most, counts.running);
            return answer;
          }).pipe(
            Effect.as({ workers: [{ name: "garden", version: "1.0.0" }] }),
            Effect.ensuring(
              Effect.sync(() => {
                counts.running -= 1;
              })
            )
          )
      ),
    ],
  };
};

/** The guard's reader on the test clock, started and with its first read done. */
const started = (
  lists: ReturnType<typeof engine>,
  seen: unknown[] = [],
  registry = Ref.makeUnsafe<Registry | undefined>(undefined)
) => {
  const classes = Ref.makeUnsafe<ReadonlyMap<string, Choice>>(new Map());
  const lock = Semaphore.makeUnsafe(1);
  return following(registry, classes, lock).pipe(
    Layer.provideMerge(
      serve(refreshLive(registry, classes, lock), ...lists.live)
    ),
    Layer.provide(store),
    Layer.provideMerge(
      testLayer({
        name: manifest.name,
        onObserve: ({ source }) => {
          seen.push(source);
        },
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
};

const changed = call(refresh, {});
/** `count` changes at once, each delivered by a call of its own. */
const changes = (count: number) =>
  Effect.all(Array.from({ length: count }, () => Effect.forkChild(changed)));
const settle = TestClock.adjust("1 second");

test("a change is read at once, and those that follow within a second share one read", async () => {
  const lists = engine();
  await Effect.gen(function* allAtOnce() {
    assert.equal(lists.counts.reads, 1);
    // No time passes on the clock for it.
    assert.deepEqual(yield* changed, { functions: 1 });
    assert.equal(lists.counts.reads, 2);
    yield* Ref.update(lists.listed, (all) => [...all, "garden::trees::water"]);
    const burst = yield* changes(40);
    yield* TestClock.adjust("900 millis");
    assert.equal(lists.counts.reads, 2);
    yield* settle;
    const answers = yield* Fiber.joinAll(burst);
    assert.equal(lists.counts.reads, 3);
    assert.deepEqual(
      new Set(answers.map((each) => each.functions)),
      new Set([2])
    );
    // After a quiet second the next one is read at once again.
    yield* settle;
    yield* changed;
    assert.equal(lists.counts.reads, 4);
  }).pipe(Effect.provide(started(lists)), Effect.runPromise);
});

test("a clock that was set back keeps no change waiting for longer than the pause", async () => {
  const lists = engine();
  await Effect.gen(function* setBack() {
    yield* TestClock.setTime(3_600_000);
    yield* changed;
    yield* TestClock.setTime(0);
    const next = yield* Effect.forkChild(changed);
    yield* settle;
    yield* Fiber.join(next);
    assert.equal(lists.counts.reads, 3);
  }).pipe(Effect.provide(started(lists)), Effect.runPromise);
});

test("changes during a read are read once more, after it and never beside it", async () => {
  const lists = engine();
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  await Effect.gen(function* during() {
    const slow = yield* Latch.make();
    lists.answersAfter(slow.await);
    const first = yield* Effect.forkChild(changed);
    yield* settle;
    assert.equal(lists.counts.reads, 2);
    // The read under way began before this function was there.
    yield* Ref.update(lists.listed, (all) => [...all, "garden::trees::fell"]);
    const later = yield* changes(10);
    yield* settle;
    // By now their pause is over and they wait for the read under way: this one joins them.
    later.push(...(yield* changes(1)));
    yield* settle;
    assert.equal(lists.counts.reads, 2);
    yield* slow.open;
    yield* Fiber.join(first);
    yield* Fiber.joinAll(later);
    assert.deepEqual(lists.counts, { most: 1, reads: 3, running: 0 });
    const known = yield* Ref.get(registry);
    assert.equal(known?.has("default/garden::trees::fell"), true);
  }).pipe(Effect.provide(started(lists, [], registry)), Effect.runPromise);
});

test("a read that fails is tried twice more, then keeps the last list, and the next change reads again", async () => {
  const lists = engine();
  const registry = Ref.makeUnsafe<Registry | undefined>(undefined);
  await Effect.gen(function* failing() {
    lists.answersAfter(
      Effect.fail(
        new CallFailed({
          code: "TIMEOUT",
          functionId: "engine::workers::list",
          message: "timed out",
        })
      )
    );
    yield* Ref.set(lists.listed, []);
    const failed = yield* Effect.forkChild(Effect.exit(changed));
    yield* settle;
    assert.equal(lists.counts.reads, 3);
    yield* settle;
    assert.equal(lists.counts.reads, 4);
    assert.equal((yield* Fiber.join(failed))._tag, "Failure");
    assert.equal((yield* Ref.get(registry))?.size, 1);
    lists.answersAfter(Effect.void);
    const next = yield* Effect.forkChild(changed);
    yield* settle;
    assert.deepEqual(yield* Fiber.join(next), { functions: 0 });
  }).pipe(Effect.provide(started(lists, [], registry)), Effect.runPromise);
});

test("the engine is asked only to say that its functions changed, not to send them all", async () => {
  const seen: unknown[] = [];
  await Effect.void.pipe(
    Effect.provide(started(engine(), seen)),
    Effect.runPromise
  );
  assert.deepEqual(seen, [
    { capture: [], function_id: "engine::on-functions-changed" },
  ]);
});
