// What the engine's own news costs: a call for each change, on an engine where every open tab makes
// changes by the dozen. The worker listens only for a page that is open, looks once for all that came
// together, and writes no line for a call that says no more than that.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, serve, testLayer } from "iii-effect";
import type { ObserveSource } from "iii-effect";
import { test } from "vitest";

import { changedLive, makeChanges } from "../src/changes.ts";
import { changed, engineChanged } from "../src/contracts.ts";
import { engine } from "./snapshot.ts";

interface World {
  isOpen: boolean;
  readonly lines: string[];
  looks: number;
  readonly observed: ObserveSource[];
  told: number;
}

const makeWorld = (): World => ({
  isOpen: false,
  lines: [],
  looks: 0,
  observed: [],
  told: 0,
});

const onWorld = async (
  world: World,
  use: Effect.Effect<void, unknown, Layer.Success<ReturnType<typeof testLayer>>>
) => {
  const answers = engine();
  const functions = Layer.unwrap(
    makeChanges.pipe(
      Effect.map(({ engineChangedLive, following }) =>
        following.pipe(
          Layer.provideMerge(serve(changedLive, engineChangedLive))
        )
      )
    )
  );
  await Effect.runPromise(
    use.pipe(
      Effect.provide(
        functions.pipe(
          Layer.provideMerge(
            testLayer({
              intercept: (made, proceed) => {
                // Read by a look alone; the functions are read once by whatever serves.
                world.looks +=
                  made.functionId === "engine::observers::list" ? 1 : 0;
                world.told += made.functionId === changed.id ? 1 : 0;
                return answers(made, proceed);
              },
              name: "apps",
              observed: (id) => id === changed.id && world.isOpen,
              onEvent: (event) => {
                world.lines.push(JSON.stringify(event));
              },
              onObserve: ({ source }) => {
                world.observed.push(source);
              },
            })
          ),
          Layer.provideMerge(TestClock.layer())
        )
      )
    )
  );
};

const news = (times: number) =>
  Effect.forEach(Array.from({ length: times }), () => call(engineChanged, {}), {
    discard: true,
  });

test("with no page open it follows nothing but who opens one, and never looks", async () => {
  const world = makeWorld();
  await onWorld(
    world,
    Effect.gen(function* nobodyThere() {
      yield* TestClock.adjust("5 seconds");
      yield* news(20);
      yield* TestClock.adjust("5 seconds");
    })
  );
  assert.equal(world.looks, 0);
  assert.deepEqual(
    world.observed.map(({ filters }) => filters),
    [{ "input.function_id": { $eq: changed.id } }]
  );
});

test("with a page open a burst is one look, one word where an app changed, and no line in the log", async () => {
  const world = makeWorld();
  world.isOpen = true;
  await onWorld(
    world,
    Effect.gen(function* pageOpen() {
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual([world.looks, world.told], [1, 1]);
      yield* news(500);
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual([world.looks, world.told], [2, 1]);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual([world.looks, world.told], [2, 1]);
    })
  );
  assert.equal(
    world.lines.filter((line) => line.includes(engineChanged.id)).length,
    0
  );
  const observers = world.observed.filter(
    ({ function_id }) => function_id === "engine::on-observers-changed"
  );
  assert.equal(observers.length, 2);
  // The engine itself leaves out what tabs make: it would be a call each.
  assert.match(
    JSON.stringify(observers[1]?.filters),
    /^\{"\$not":.*"input\.target":\{"\$prefix":"iii::"\}/u
  );
});

test("once the page is closed it follows nothing any more, and again when it is opened", async () => {
  const world = makeWorld();
  world.isOpen = true;
  await onWorld(
    world,
    Effect.gen(function* closing() {
      yield* TestClock.adjust("2 seconds");
      assert.equal(world.observed.length, 4);
      world.isOpen = false;
      yield* news(1);
      yield* TestClock.adjust("2 seconds");
      yield* news(5);
      yield* TestClock.adjust("2 seconds");
      assert.equal(world.looks, 1);
      world.isOpen = true;
      yield* news(1);
      yield* TestClock.adjust("2 seconds");
      // Made anew, so they were closed in between; the page that came is told once.
      assert.equal(world.observed.length, 7);
      assert.deepEqual([world.looks, world.told], [2, 2]);
    })
  );
});
