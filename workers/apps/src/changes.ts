// Tells the page when its data is old. The engine says when workers, functions or observers
// changed, which every command line and browser tab does too; so this looks for itself, and raises
// apps::on-changed only when an app really did. It listens and looks only while something observes that.
import { Effect, Exit, Layer, Queue, Ref, Scope, Stream } from "effect";
import {
  EvlogLogger,
  implement,
  isObserved,
  observe,
  raise,
  reconnects,
  saidOnce,
} from "iii-effect";
import type { ObserveSource } from "iii-effect";

import { changed, engineChanged } from "./contracts.ts";
import { readEngine } from "./engine.ts";
import { indexOf, printOf, TAB } from "./lookup.ts";

const OBSERVERS = "engine::on-observers-changed";
/** Whoever starts or stops to observe `changed`, such as an open page: a handful of calls a day. */
const LISTENERS: ObserveSource = {
  capture: [],
  filters: { "input.function_id": { $eq: changed.id } },
  function_id: OBSERVERS,
};
/** `capture: []`: the engine would hand over every function there is, each time. */
const SOURCES: readonly ObserveSource[] = [
  { capture: [], function_id: "engine::on-workers-changed" },
  { capture: [], function_id: "engine::on-functions-changed" },
  {
    capture: [],
    // Every tab of the console makes observers by the dozen, one call each. They are no app's, so
    // the engine leaves them out, with those of its own news and of pages' files.
    filters: {
      $not: {
        $or: [
          { "input.target": { $prefix: TAB } },
          { "input.function_id": { $prefix: "engine::" } },
          { "input.function_id": { $prefix: "ade::ui::" } },
        ],
      },
    },
    function_id: OBSERVERS,
  },
];

/** A worker starting registers its functions and observers over a moment: looked at once, after. */
const SETTLE = "1 second";

export const changedLive = implement(changed, (event) => Effect.succeed(event));

/** The page's news of changes: the observers of the engine, and the look that follows them. */
export const makeChanges = Effect.gen(function* makeChanges() {
  const asked = yield* Queue.sliding<"look">(1);
  const last = yield* Ref.make<string | undefined>(undefined);
  /** What closes the observers of `SOURCES`, while they are there. */
  const listening = yield* Ref.make<Scope.Closeable | undefined>(undefined);

  const stopListening = Effect.gen(function* stop() {
    const scope = yield* Ref.getAndSet(listening, undefined);
    if (scope !== undefined) {
      yield* Scope.close(scope, Exit.void);
    }
  });
  const startListening = Effect.gen(function* start() {
    if ((yield* Ref.get(listening)) !== undefined) {
      return;
    }
    const scope = yield* Scope.make();
    // Kept before the first one is there: what fails half way is closed with the rest.
    yield* Ref.set(listening, scope);
    yield* Effect.forEach(
      SOURCES,
      (source) =>
        observe(source, engineChanged, {
          id: `${engineChanged.id}@${source.function_id}`,
          max_in_flight: 1,
        }),
      { discard: true }
    ).pipe(
      Scope.provide(scope),
      Effect.onError(() => stopListening)
    );
  });

  const look = Effect.gen(function* lookNow() {
    if (!(yield* isObserved(changed))) {
      // Nobody listens: the next one to come reads for itself.
      yield* stopListening;
      yield* Ref.set(last, undefined);
      return;
    }
    // Before the look, so that nothing falls between the two. Without them nothing would ask again.
    yield* startListening.pipe(
      Effect.tapError(() => Queue.offer(asked, "look"))
    );
    const index = indexOf(yield* readEngine);
    const print = printOf(index);
    if ((yield* Ref.get(last)) !== print) {
      yield* raise(changed, { apps: index.workers.size });
      // Only now: a raise that failed is made again at the next look.
      yield* Ref.set(last, print);
    }
  });
  const following = Layer.effectDiscard(
    Effect.gen(function* follow() {
      yield* Effect.addFinalizer(() => stopListening);
      yield* observe(LISTENERS, engineChanged, {
        id: `${engineChanged.id}@listeners`,
        max_in_flight: 1,
      });
      // One that listened before this worker started is told of by no event.
      yield* Queue.offer(asked, "look");
      yield* reconnects.pipe(
        Stream.runForEach(() => Queue.offer(asked, "look")),
        Effect.forkScoped
      );
      yield* Queue.take(asked).pipe(
        Effect.andThen(Effect.sleep(SETTLE)),
        Effect.andThen(Queue.clear(asked)),
        Effect.andThen(look.pipe(saidOnce("looking whether an app changed"))),
        Effect.forever,
        Effect.forkScoped
      );
    })
  );
  const engineChangedLive = implement(engineChanged, () =>
    Effect.gen(function* askForLook() {
      // It only says that something may have changed: a line for each would crowd out everybody's.
      (yield* EvlogLogger).discard();
      yield* Queue.offer(asked, "look");
      return {};
    })
  );
  return { engineChangedLive, following };
});
