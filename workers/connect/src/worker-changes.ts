// The engine tells of every connection that comes or goes, a command line's single call and an open
// page among them. Each open Connections page reads several lists again when connect passes one on,
// so connect looks at the workers itself and passes on only that one of them came, went or started
// again, never more often than PAUSE.
import { Clock, Context, Effect, Layer, Option, Queue, Stream } from "effect";
import { withLogger } from "evlog/effect";
import { call, implement, raise, reconnects, saidOnce } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { workersList } from "./callees.ts";
import { engineWorkersChanged, stepsWorkersChanged } from "./contracts.ts";
import { voidUsesOf } from "./declared-use.ts";
import type { InUse } from "./declared-use.ts";
import { LastAnswers } from "./last-answers.ts";
import { RUNNING } from "./service-owners.ts";

/** A worker's connection, its name and its functions reach the engine one after the other. */
const SETTLES = "1 second";
/** The least time from one look at the engine's workers to the next. */
const PAUSE = "4 seconds";

interface Changes {
  /** The engine said a connection came or went. Answers at once; the look follows. */
  readonly told: Effect.Effect<void>;
}

export class WorkerChanges extends Context.Service<WorkerChanges, Changes>()(
  "connect/WorkerChanges"
) {}

type Listed = (typeof workersList.output.Type)["workers"][number];

/**
 * Which workers run, each with its connection: what else the engine says of one may change while it
 * works, and is nothing the page shows. A name with a colon is no worker's the page could
 * show, since function ids are split there: it is a command line's (`iii-cli:call`), a page's
 * (`browser:…`) or a program's that gave none.
 */
const connectionsOf = (workers: readonly Listed[]) =>
  workers
    .filter(({ status }) => RUNNING.has(status))
    .flatMap(({ id, name }) =>
      name === null || name.includes(":") ? [] : [{ id, name }]
    )
    .toSorted((one, other) => one.name.localeCompare(other.name));

export const runningOf = (workers: readonly Listed[]): string =>
  JSON.stringify(connectionsOf(workers).map(({ id, name }) => [name, id]));

/** These workers connected again: whatever they said before is void. */
export const workersCameBack = Effect.fnUntraced(function* workersCameBack(
  workers: ReadonlySet<string>
) {
  const { reads } = yield* LastAnswers;
  reads.forgetOf(workers, yield* Clock.currentTimeMillis);
  yield* voidUsesOf(workers);
});

export const workerChangesLayer = Layer.effect(
  WorkerChanges,
  Effect.gen(function* workerChanges() {
    const context = yield* Effect.context<IIIWorker | InUse | LastAnswers>();
    // One is enough: whatever came before a look is in it.
    const waiting = yield* Queue.sliding<undefined>(1);
    let known: string | undefined;
    // A worker that just connected may still be registering its functions: a change is told twice.
    let again = false;
    /** The connections seen at the last look. */
    let seen = new Set<string | undefined>();
    const look = Effect.gen(function* look() {
      const { workers } = yield* call(workersList, {});
      const running = runningOf(workers);
      const now = connectionsOf(workers);
      // Before the pages are told, so that their lists say nothing from an earlier connection.
      yield* workersCameBack(
        new Set(now.flatMap(({ id, name }) => (seen.has(id) ? [] : [name])))
      );
      seen = new Set(now.map(({ id }) => id));
      const changed = running !== known;
      if (!changed && !again) {
        return;
      }
      // A raise that fails may have landed all the same: what the pages know is open until one is
      // answered, so the next look tells them whatever it finds.
      known = undefined;
      yield* raise(stepsWorkersChanged, {});
      known = running;
      again = changed;
    }).pipe(
      saidOnce("telling the page of a worker's change"),
      withLogger("connect.worker-changes")
    );
    yield* Effect.gen(function* looking() {
      yield* Queue.take(waiting);
      yield* Effect.sleep(SETTLES);
      yield* Queue.clear(waiting);
      const looked = yield* look;
      if (again || Option.isNone(looked)) {
        yield* Queue.offer(waiting, undefined);
      }
      yield* Effect.sleep(PAUSE);
    }).pipe(Effect.forever, Effect.provideContext(context), Effect.forkScoped);
    // What came or went while connect was away, no event tells.
    yield* reconnects.pipe(
      Stream.runForEach(() => Queue.offer(waiting, undefined)),
      Effect.provideContext(context),
      Effect.forkScoped
    );
    return {
      told: Queue.offer(waiting, undefined).pipe(Effect.asVoid),
    };
  })
);

export const engineWorkersChangedLive = implement(engineWorkersChanged, () =>
  Effect.gen(function* changed() {
    yield* (yield* WorkerChanges).told;
    return {};
  })
);
