// The listeners and the machine side by side, what they are doing as a function, and its changes as
// an event.
import { Cause, Clock, Effect, Layer, Stream, SubscriptionRef } from "effect";
import { implement, isObserved, raise, sayingChanges } from "iii-effect";

import { Board, shortOf, shown } from "./board.ts";
import type { Status } from "./board.ts";
import { jobFinished, status, statusChanged } from "./contracts.ts";
import { listener } from "./listener.ts";
import type { Listening } from "./listener.ts";
import { machineLoop } from "./machine.ts";
import { nameOf } from "./name-of.ts";
import { settings } from "./settings.ts";

const now = Effect.gen(function* current() {
  const { state } = yield* Board;
  const { take_jobs } = yield* settings.get;
  return shown(
    yield* SubscriptionRef.get(state),
    take_jobs,
    yield* Clock.currentTimeMillis
  );
});

/** Tells whoever observes it what a repository is doing now, once for each change. */
const telling = Effect.gen(function* telling() {
  const { state } = yield* Board;
  const told = new Map<string, string>();
  const tell = (row: Status) =>
    Effect.gen(function* tellOne() {
      const said = JSON.stringify(row);
      if (told.get(row.repository) === said) {
        return;
      }
      told.set(row.repository, said);
      if (yield* isObserved(statusChanged)) {
        yield* raise(statusChanged, {
          repository: shortOf(row.repository),
          state: row.state,
        }).pipe(sayingChanges("telling what changed"), Effect.ignore);
      }
    });
  yield* Stream.merge(SubscriptionRef.changes(state), settings.changes).pipe(
    Stream.runForEach(() =>
      now.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => tell(row), { discard: true })
        ),
        Effect.catchDefect((broken) =>
          Effect.logError(
            `telling what changed broke (${nameOf(Cause.die(broken))})`
          )
        )
      )
    )
  );
});

export interface JobsOptions extends Listening {
  readonly repositories: readonly string[];
}

/** Everything that goes on by itself. When the worker stops, all of it stops at once. */
export const jobsLive = ({ repositories, ...options }: JobsOptions) =>
  Layer.effectDiscard(
    Effect.all(
      [
        machineLoop,
        telling,
        ...repositories.map((repository) => listener(options, repository)),
      ],
      { concurrency: "unbounded", discard: true }
    ).pipe(Effect.forkScoped)
  );

export const statusLive = implement(status, () =>
  Effect.gen(function* statusHandler() {
    const { label, problem } = yield* Board;
    return { label, problem, repositories: yield* now };
  })
);
export const jobFinishedLive = implement(jobFinished, (event) =>
  Effect.succeed(event)
);
export const statusChangedLive = implement(statusChanged, (event) =>
  Effect.succeed(event)
);
