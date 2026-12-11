// How a worker's settings reach the configuration worker at start: the entry is ensured, its
// changes observed, and the stored value read, each retried with backoff while the configuration
// worker is away and said (once, or on every refusal) in a wide event with `settings.defaults`.
// Observing never holds up the first read; once the observer is active the entry is read again, so
// a change made in between is not missed. A failed observer leaves nothing behind.
import { Effect, Exit, Scope } from "effect";
import type { Scope as ScopeType } from "effect";

import type { ObserveFailed } from "./failures.ts";
import type { IIIWorker } from "./service.ts";
import { classify, isUnavailable, RETRY } from "./settings-entry.ts";
import type {
  SettingsRejected,
  SettingsUnavailable,
} from "./settings-entry.ts";

type Failure = SettingsRejected | SettingsUnavailable;

export const startSettings = (options: {
  readonly entry: string;
  /** Registers the entry, or refreshes its schema. */
  readonly ensure: Effect.Effect<unknown, Failure, IIIWorker>;
  /** Observes the entry's changes for as long as the scope it is given lives. */
  readonly observeChanges: Effect.Effect<
    void,
    ObserveFailed,
    IIIWorker | ScopeType.Scope
  >;
  /** Completes once the entry has been read, by any read. */
  readonly readOnce: Effect.Effect<void>;
  /** Reads the entry until it is read, in its own wide event named by `trigger`. */
  readonly reloadUntilRead: (
    trigger: string
  ) => Effect.Effect<void, never, IIIWorker>;
  /** The settings layer's scope: what the observer lives in. */
  readonly scope: ScopeType.Scope;
  /** Runs an effect as one wide event of the settings with these fields. */
  readonly unitOf: (
    fields: Record<string, unknown>
  ) => <A, E>(self: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}) => {
  const { entry, scope } = options;
  // The worker runs on the defaults until it can read the entry: a refusal is said each time,
  // the first passing failure once.
  let toldUnavailable = false;
  const tell = (step: string) => (failure: Failure) => {
    if (isUnavailable(failure) && toldUnavailable) {
      return Effect.void;
    }
    toldUnavailable ||= isUnavailable(failure);
    return Effect.fail(failure).pipe(
      options.unitOf({
        settings: { defaults: true, entry, step, trigger: "start" },
      }),
      Effect.ignore
    );
  };

  // Each attempt in its own scope, closed when it fails.
  const observeOnce = Effect.gen(function* observeEntry() {
    const attempt = yield* Scope.fork(scope);
    yield* options.observeChanges.pipe(
      Scope.provide(attempt),
      Effect.mapError((failed) => classify(entry, failed)),
      Effect.onError(() => Scope.close(attempt, Exit.void))
    );
  });
  const observeEntry = observeOnce.pipe(
    Effect.tapError(tell("observe")),
    Effect.retry({ schedule: RETRY, while: isUnavailable }),
    // The first read does not wait for the observer, so a change made before the observer was
    // active reached no one: read once more now that it is, after the first successful read
    // (while the configuration worker is away, that one is already trying).
    Effect.andThen(options.readOnce),
    Effect.andThen(options.reloadUntilRead("observe")),
    Effect.ignore
  );

  return Effect.gen(function* start() {
    yield* options.ensure.pipe(
      Effect.tapError(tell("ensure")),
      Effect.retry({ schedule: RETRY, while: isUnavailable }),
      Effect.ignore
    );
    // A refused observer still leaves the reads at start and on every reconnect.
    yield* Effect.forkIn(observeEntry, scope);
    yield* options.reloadUntilRead("start");
  });
};
