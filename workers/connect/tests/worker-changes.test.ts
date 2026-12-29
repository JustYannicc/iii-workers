// Every connection to the engine is told to connect, a command line's single call among them. An
// open Connections page reads its lists again only when a worker came, went or started again.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { workersList } from "../src/callees.ts";
import { engineWorkersChanged, stepsWorkersChanged } from "../src/contracts.ts";
import { inUseLayer } from "../src/declared-use.ts";
import { LastAnswers, lastAnswersLayer } from "../src/last-answers.ts";
import {
  engineWorkersChangedLive,
  workerChangesLayer,
} from "../src/worker-changes.ts";

const worker = (name: string, connection = "first") => ({
  id: `${name}-${connection}`,
  name,
  status: "connected",
});

/** The engine's workers, and how often connect looked at them and told the pages. */
const engine = () => {
  const state = {
    /** The pages can't be told. */
    deaf: false,
    looks: 0,
    /** The pages are told, and connect hears that they were not. */
    lost: false,
    /** The engine doesn't list its workers. */
    refuses: false,
    told: 0,
    workers: [worker("browser"), worker("mail")],
  };
  const layer = serve(
    implement(workersList, () =>
      Effect.sync(() => {
        state.looks += 1;
        if (state.refuses) {
          throw new Error("the engine is away");
        }
        return { workers: state.workers };
      })
    ),
    implement(stepsWorkersChanged, () =>
      Effect.sync(() => {
        if (state.deaf) {
          throw new Error("nobody hears it");
        }
        state.told += 1;
        if (state.lost) {
          throw new Error("the answer is lost");
        }
        return {};
      })
    ),
    engineWorkersChangedLive
  ).pipe(
    Layer.provideMerge(workerChangesLayer),
    Layer.provideMerge(Layer.mergeAll(inUseLayer, lastAnswersLayer)),
    Layer.provideMerge(testLayer()),
    Layer.provideMerge(TestClock.layer())
  );
  /** What was counted since the last time this was asked. */
  const since = () => {
    const { looks, told } = state;
    state.looks = 0;
    state.told = 0;
    return { looks, told };
  };
  return { layer, since, state };
};

type Engine = ReturnType<typeof engine>;

/** The engine says that some connection came or went. */
const event = call(engineWorkersChanged, {});

/** Runs `body` once connect knows the workers, the clock moved by hand. */
const known = async (
  body: (
    of: Engine
  ) => Effect.Effect<void, unknown, Layer.Success<Engine["layer"]>>
) => {
  const world = engine();
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* started() {
      yield* event;
      yield* TestClock.adjust("30 seconds");
      world.since();
      yield* body(world);
    }).pipe(Effect.provide(world.layer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
};

test("command lines and pages that come and go tell no page anything, and are looked at now and then", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* calls() {
      const { workers } = state;
      // A minute of 80 calls: each is there for a moment, and tells of itself three times.
      for (let each = 0; each < 80; each += 1) {
        state.workers = [
          ...workers,
          worker("iii-cli:call", `${each}`),
          worker("browser:1f2e", `${each}`),
        ];
        yield* event;
        yield* event;
        yield* TestClock.adjust("375 millis");
        state.workers = workers;
        yield* event;
        yield* TestClock.adjust("375 millis");
      }
      yield* TestClock.adjust("10 seconds");
      const { looks, told } = since();
      assert.equal(told, 0);
      assert.ok(looks > 0 && looks <= 15, `${looks} looks`);
    })
  );
});

test("a worker that comes, goes or starts again is told within a second, and once more when it has settled", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* changes() {
      const { workers } = state;
      for (const next of [
        [...workers, worker("music")],
        workers,
        [worker("browser", "second"), worker("mail")],
      ]) {
        state.workers = next;
        yield* event;
        yield* TestClock.adjust("1 second");
        assert.equal(since().told, 1);
        yield* TestClock.adjust("30 seconds");
        assert.equal(since().told, 1);
      }
    })
  );
});

test("what a worker said is void once it connected again, before the pages are told, and what another said is not", async () => {
  const { layer, state } = engine();
  let answers = 0;
  const askedOf = (name: string) => ({
    ask: () =>
      Effect.sync(() => {
        answers += 1;
        return { works: true } as const;
      }),
    basis: "",
    key: name,
    tell: Effect.void,
    words: () => "",
    worker: name,
  });
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* again() {
      const { reads } = yield* LastAnswers;
      const areKnown = Effect.gen(function* knownOf() {
        const both = yield* Effect.all([
          reads.last(askedOf("mail")),
          reads.last(askedOf("browser")),
        ]);
        yield* waitFor("the answers", () => !reads.isAsking());
        return both.map(Option.isSome);
      });
      yield* event;
      yield* TestClock.adjust("30 seconds");
      yield* areKnown;
      assert.deepEqual(yield* areKnown, [true, true]);
      state.workers = [worker("browser"), worker("mail", "second")];
      yield* event;
      yield* TestClock.adjust("1 second");
      assert.equal(state.told, 3);
      assert.deepEqual(yield* areKnown, [false, true]);
      assert.deepEqual(yield* areKnown, [true, true]);
      assert.ok(answers > 0);
    }).pipe(Effect.provide(layer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("many workers that start again tell the pages a few times, not once each", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* restart() {
      state.workers = [];
      for (let each = 0; each < 80; each += 1) {
        state.workers = [...state.workers, worker(`worker-${each}`)];
        yield* event;
        yield* TestClock.adjust("250 millis");
      }
      yield* TestClock.adjust("30 seconds");
      const { told } = since();
      assert.ok(told >= 2 && told <= 6, `${told} times`);
    })
  );
});

test("a look the engine doesn't answer is made again by itself, and then the change is told", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* away() {
      state.refuses = true;
      state.workers = [worker("mail")];
      yield* event;
      yield* TestClock.adjust("10 seconds");
      assert.equal(since().told, 0);
      state.refuses = false;
      yield* TestClock.adjust("5 seconds");
      assert.equal(since().told, 1);
      yield* TestClock.adjust("30 seconds");
      assert.equal(since().told, 1);
    })
  );
});

test("a change no page could be told of is told again until it is, and then connect rests", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* untold() {
      state.deaf = true;
      state.workers = [worker("mail")];
      yield* event;
      yield* TestClock.adjust("10 seconds");
      assert.equal(since().told, 0);
      state.deaf = false;
      yield* TestClock.adjust("30 seconds");
      assert.equal(since().told, 2);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(since(), { looks: 0, told: 0 });
    })
  );
});

test("a worker that is gone again before a lost answer is made up for is told of all the same", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* lost() {
      const { workers } = state;
      state.lost = true;
      state.workers = [...workers, worker("music")];
      yield* event;
      yield* TestClock.adjust("1 second");
      assert.equal(since().told, 1);
      state.lost = false;
      // The pages show music now, and the workers are again those connect last knew.
      state.workers = workers;
      yield* TestClock.adjust("30 seconds");
      assert.equal(since().told, 2);
    })
  );
});

test("a worker whose status changes while it runs is no change", async () => {
  await known(({ since, state }) =>
    Effect.gen(function* status() {
      state.workers = state.workers.map((each) => ({
        ...each,
        status: "available",
      }));
      yield* event;
      yield* TestClock.adjust("30 seconds");
      assert.equal(since().told, 0);
    })
  );
});
