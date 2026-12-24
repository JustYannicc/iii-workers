// Tells the page when its data is old. The engine says when workers, functions or observers
// changed, which every command line and browser tab does too; so this looks for itself, and raises
// apps::on-changed only when an app really did. It looks only while something observes that.
import { Effect, Layer, Queue, Ref, Stream } from "effect";
import {
  implement,
  isObserved,
  observe,
  raise,
  reconnects,
  saidOnce,
} from "iii-effect";

import { changed, engineChanged } from "./contracts.ts";
import { describeAll } from "./describe.ts";
import { readEngine } from "./engine.ts";
import { indexOf } from "./lookup.ts";

const SOURCES = [
  "engine::on-workers-changed",
  "engine::on-functions-changed",
  "engine::on-observers-changed",
] as const;

/** A worker starting registers its functions and observers over a moment: looked at once, after. */
const SETTLE = "500 millis";

/** Everything the page shows but the next time a schedule runs, which passes on its own. */
const fingerprint = readEngine.pipe(
  Effect.map((snapshot) => {
    const apps = describeAll(indexOf(snapshot));
    return {
      apps: apps.length,
      print: JSON.stringify(
        apps.map(({ starts, ...app }) => ({
          ...app,
          starts: {
            ...starts,
            schedules: starts.schedules.map(
              ({ next_at: _passes, ...schedule }) => schedule
            ),
          },
        }))
      ),
    };
  })
);

export const changedLive = implement(changed, (event) => Effect.succeed(event));

/** The page's news of changes: the observers of the engine, and the look that follows them. */
export const makeChanges = Effect.gen(function* makeChanges() {
  const asked = yield* Queue.sliding<"look">(1);
  const last = yield* Ref.make<string | undefined>(undefined);
  const look = Effect.gen(function* lookNow() {
    if (!(yield* isObserved(changed))) {
      // Nobody listens: the next one to come reads for itself.
      yield* Ref.set(last, undefined);
      return;
    }
    const { apps, print } = yield* fingerprint;
    if ((yield* Ref.get(last)) !== print) {
      yield* raise(changed, { apps });
      // Only now: a raise that failed is made again at the next look.
      yield* Ref.set(last, print);
    }
  });
  const following = Layer.effectDiscard(
    Effect.gen(function* follow() {
      for (const source of SOURCES) {
        // `capture: []`: the engine would hand over every function there is, each time.
        yield* observe({ capture: [], function_id: source }, engineChanged, {
          id: `${engineChanged.id}@${source}`,
          max_in_flight: 1,
        });
      }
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
    Queue.offer(asked, "look").pipe(Effect.as({}))
  );
  return { engineChangedLive, following };
});
