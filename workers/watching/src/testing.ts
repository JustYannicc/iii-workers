// The watching layer on a test worker, for a service's tests and the layer's own: its functions,
// iii's database worker on node:sqlite, the engine's function list answered from the stand-in or
// real provider implementations a test serves, and every watching::on-watch it raises collected.
//
//   import { withWatching } from "watching/testing";
//   const { run } = withWatching([listsLive, releasesLive]);
//   // A service with settings: withWatching(providers, {}, settings.of({ ... }))
//   const result = await run(call(listLists, {}));
//
// A service whose only route is its own web pages also scans what it writes with scanForLeaks
// (src/leaks.ts), so none of its site's internals reach a reader.
import { setImmediate as immediate } from "node:timers/promises";

import { Effect, Fiber, Layer } from "effect";
import type { Scope } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { implement, serve, testLayer } from "iii-effect";
import type {
  EvlogLogger,
  IIIWorker,
  Implementation,
  TestLayerOptions,
} from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { databaseInMemory } from "iii-effect-adapters/testing/database";

import manifest from "../package.json" with { type: "json" };
import { archiveLive } from "./archive.ts";
import type { WatchChange } from "./contracts.ts";
import { onWatch } from "./contracts.ts";
import {
  correctLive,
  describeForgetLive,
  forgetLive,
  getPlayLive,
  importHistoryLive,
  listHistoryLive,
  recordLive,
} from "./history.ts";
import { laterLive } from "./later.ts";
import { routerLive } from "./router.ts";
import { settings } from "./settings.ts";
import { standingLive } from "./standing.ts";
import { migrate } from "./store.ts";
import { forgetVersions, listFunctions } from "./version.ts";

// A service's real providers need the worker to call through (to connect, say), which the test
// worker gives them, their wide event and scope, which serve gives every handler, and whatever
// else `provide` gives them, such as the service's settings.
type Handled<R> = IIIWorker | EvlogLogger | Scope.Scope | R;
// oxlint-disable-next-line typescript/no-explicit-any -- stand-ins of any contract
type Served<R> = Implementation<any, any, any, Handled<R>>;

export const withWatching = <R = never>(
  providers: readonly Served<R>[] = [],
  settled: Partial<{
    finished_fraction: number;
    merge_minutes: number;
    my_viewers: readonly string[];
    service_timeout_seconds: number;
  }> = {},
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- with nothing to provide, R is never
  provide: Layer.Layer<R> = Layer.empty as Layer.Layer<R>,
  /** More of testLayer's options, such as the `caller` an agent's calls come from. */
  options: Pick<TestLayerOptions, "caller"> = {}
) => {
  const events: WideEvent[] = [];
  const raised: WatchChange[] = [];
  const database = databaseInMemory();
  const ids = providers.map((each) => each.spec.id);
  const functions = serve(
    ...routerLive,
    recordLive,
    listHistoryLive,
    getPlayLive,
    correctLive,
    forgetLive,
    describeForgetLive,
    importHistoryLive,
    ...archiveLive,
    ...laterLive,
    ...standingLive,
    implement(onWatch, (change) =>
      Effect.sync(() => {
        raised.push(change);
        return change;
      })
    ),
    implement(listFunctions, () =>
      Effect.succeed({ functions: ids.map((function_id) => ({ function_id })) })
    ),
    ...providers
  );
  const history = Layer.effectDiscard(migrate).pipe(
    Layer.provideMerge(sqlClient({}))
  );
  // Each test layer reads every service's version afresh, when it is built.
  const fresh = Layer.effectDiscard(Effect.sync(forgetVersions));
  const live = Layer.merge(functions, fresh).pipe(
    Layer.provide(provide),
    Layer.provide(history),
    Layer.provide(
      settings.of({
        finished_fraction: 0.9,
        merge_minutes: 60,
        my_viewers: [],
        service_timeout_seconds: 5,
        ...settled,
      })
    ),
    Layer.provideMerge(database.layer),
    Layer.provideMerge(
      testLayer({
        ...options,
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const run = async <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
    await Effect.runPromise(Effect.result(effect).pipe(Effect.provide(live)));
  /**
   * The same on Effect's TestClock: the layer's deadlines and sleeps wait for `TestClock.adjust`,
   * and `pendingSleeps` says how many timers wait, so a test moves the clock only once they do.
   */
  const runOnTestClock = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker | TestClock.TestClock>
  ) =>
    await Effect.runPromise(
      Effect.result(effect).pipe(
        Effect.provide(live.pipe(Layer.provideMerge(TestClock.layer())))
      )
    );
  return { events, raised, run, runOnTestClock };
};

/** How many timers wait on the TestClock now. */
export const pendingSleeps = TestClock.testClockWith((clock) =>
  Effect.sync(() => clock.stateUnsafe().sleeps.length)
);

/** Lets pending work in other fibers and promises run, without moving any clock. */
const settle = Effect.promise(async () => {
  await immediate();
}).pipe(Effect.repeat({ times: 19 }));

/**
 * Runs `effect` on the TestClock, moving it forward `stepMs` at a time, with pending work settled
 * between steps, until the effect ends: what times out is decided by the test clock alone.
 */
export const untilSettled = <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  stepMs = 100
) =>
  Effect.gen(function* stepped() {
    const fiber = yield* Effect.forkChild(effect);
    // Until the call ends, then until no timer is left, so no handler is still running when the
    // test worker shuts down (its grace period would wait on this clock too).
    for (let moved = 0; moved < 120_000; moved += stepMs) {
      yield* settle;
      if (fiber.pollUnsafe() !== undefined && (yield* pendingSleeps) === 0) {
        break;
      }
      yield* TestClock.adjust(stepMs);
    }
    if (fiber.pollUnsafe() === undefined) {
      yield* Fiber.interrupt(fiber);
      return yield* Effect.die(
        new Error(
          "untilSettled: the effect had not ended after two minutes of test time"
        )
      );
    }
    return yield* Fiber.join(fiber);
  });

export {
  comments,
  contractTexts,
  fileText,
  identifiersIn,
  isContract,
  keys,
  layerNames,
  literals,
  patterns,
  scanForLeaks,
  schemaTexts,
  serviceTexts,
  sourceStrings,
  yamlText,
} from "./leaks.ts";
export type { Contract, Finding, Text } from "./leaks.ts";
