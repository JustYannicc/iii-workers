// Whether the message history can be used now. The hub starts and serves without its database:
// the tables are created in the background, tried again with capped exponential backoff
// (historyRetrySeconds doubling up to historyRetryMostSeconds, read on every try), and the store is
// used only once that worked. Every use of the store goes through `stored`, which refuses before
// the migration worked and remembers the kind of the last failure that says the store is away, so
// messages::backends::list can say why. Only kinds are kept and said: PostgreSQL's own message can
// quote a row.
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Ref,
  Schedule,
} from "effect";
import type { Schema } from "effect";
import { SqlError } from "effect/sql";
import type { Migrator } from "effect/sql";
import { sayingChanges } from "iii-effect";

import { BackendUnavailable } from "./model.ts";
import { settings } from "./settings.ts";
import { migrate, whatFailed } from "./store.ts";

/** Where the history stands: its tables made or not, and the last failure that said it is away. */
export interface Availability {
  readonly migrated: boolean;
  readonly failed: string | undefined;
}

export class HistoryState extends Context.Service<
  HistoryState,
  {
    readonly now: Ref.Ref<Availability>;
    /** Done once the tables exist. */
    readonly ready: Deferred.Deferred<true>;
  }
>()("messages/HistoryState") {}

/** The `backend` the history's failures name. */
export const HISTORY = "history";

/** Failures that say the store is away, not that it refused one row: reads go to the backend. */
const away = new WeakSet<BackendUnavailable>();

/** Kinds of SqlError that say the database cannot be reached or used now. */
const AWAY = new Set([
  "AuthenticationError",
  "AuthorizationError",
  "ConnectionError",
  "LockTimeoutError",
  "StatementTimeoutError",
  "UnknownError",
]);

/** Whether a failure of the store says the database cannot be reached or used now. */
const saysAway = (failed: SqlError.SqlError | Schema.SchemaError) =>
  failed._tag === "SqlError" && AWAY.has(failed.reason._tag);

/** The history away, for `reason`: reads that can go to a backend do. */
export const historyAway = (reason: string) => {
  const failure = new BackendUnavailable({
    backend: HISTORY,
    reason: `history unavailable: ${reason}`,
  });
  away.add(failure);
  return failure;
};

/** Whether a failure says the history is away (as opposed to a refusal of one statement). */
export const isHistoryAway = (failed: { readonly _tag: string }): boolean =>
  failed instanceof BackendUnavailable && away.has(failed);

const NOT_YET = "its tables are not created yet";

/** Fails as `historyAway` until the tables exist. */
export const whenUsable = Effect.gen(function* checking() {
  const { now } = yield* HistoryState;
  const at = yield* Ref.get(now);
  if (!at.migrated) {
    return yield* historyAway(at.failed ?? NOT_YET);
  }
});

/** What messages::backends::list says of the history: up, or away and why. */
export const availability = Effect.gen(function* reading() {
  const { now } = yield* HistoryState;
  const at = yield* Ref.get(now);
  if (at.migrated && at.failed === undefined) {
    return { available: true };
  }
  return {
    available: false,
    reason: `history unavailable: ${at.failed ?? NOT_YET}`,
  };
});

/**
 * Runs `effect` on the store once its tables exist. A failure is a `BackendUnavailable` of the
 * history naming only its kind; one that says the store is away is remembered for the status, and
 * the next statement that works forgets it.
 */
export const stored = <A, E extends SqlError.SqlError | Schema.SchemaError, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* using() {
    yield* whenUsable;
    const { now } = yield* HistoryState;
    return yield* effect.pipe(
      Effect.tap(() =>
        Ref.update(now, (at) =>
          at.failed === undefined ? at : { ...at, failed: undefined }
        )
      ),
      Effect.tapError((failed) =>
        saysAway(failed)
          ? Ref.update(now, (at) => ({ ...at, failed: whatFailed(failed) }))
          : Effect.void
      ),
      Effect.mapError((failed) =>
        saysAway(failed)
          ? historyAway(whatFailed(failed))
          : new BackendUnavailable({
              backend: HISTORY,
              reason: `the message history could not be read or written: ${whatFailed(failed)}`,
            })
      )
    );
  });

/** A failed migration in words that hold nothing stored. */
const migrationFailed = (
  failed: Migrator.MigrationError | SqlError.SqlError
): string => {
  if (failed._tag === "SqlError") {
    return whatFailed(failed);
  }
  const cause =
    failed.cause instanceof SqlError.SqlError
      ? `, ${failed.cause.reason._tag}`
      : "";
  return `creating its tables failed (${failed.kind}${cause})`;
};

/** The wait before the next try: historyRetrySeconds doubled per try, at most historyRetryMostSeconds. */
const backoff = Schedule.forever.pipe(
  Schedule.modifyDelay(({ attempt }) =>
    settings.get.pipe(
      Effect.map(({ historyRetryMostSeconds, historyRetrySeconds }) =>
        Duration.seconds(
          Math.min(
            historyRetrySeconds * 2 ** Math.max(0, attempt - 1),
            historyRetryMostSeconds
          )
        )
      )
    )
  )
);

/**
 * The history's state, its tables made in the background. `onReady` runs once they exist (the
 * backfill, to read again what arrived while the store was away); its failure is said and left
 * to the next scheduled run.
 */
export const historyLayer = <E, R>(onReady: Effect.Effect<unknown, E, R>) =>
  Layer.effect(HistoryState)(
    Effect.gen(function* starting() {
      const now = yield* Ref.make<Availability>({
        failed: undefined,
        migrated: false,
      });
      const ready = yield* Deferred.make<true>();
      const attempt = migrate.pipe(
        Effect.mapError(migrationFailed),
        // A defect (the database worker answering something unreadable) is tried again too.
        Effect.catchDefect(() => Effect.fail("a defect")),
        Effect.tapError((said) =>
          Ref.set(now, { failed: said, migrated: false })
        ),
        // Said by kind only (the string above), before it becomes the history's failure.
        sayingChanges("the message history's tables"),
        Effect.mapError(historyAway)
      );
      yield* attempt.pipe(
        Effect.retry(backoff),
        Effect.andThen(Ref.set(now, { failed: undefined, migrated: true })),
        Effect.andThen(Deferred.succeed(ready, true)),
        Effect.andThen(
          onReady.pipe(
            sayingChanges("the backfill once the history is back", {
              say: "kind",
            }),
            // Swallowed on purpose: said above; the next scheduled run reads the gaps again.
            Effect.ignore
          )
        ),
        Effect.forkScoped
      );
      return { now, ready };
    })
  );

/** Waits until the history's tables exist. */
export const historyReady = Effect.gen(function* waiting() {
  const { ready } = yield* HistoryState;
  yield* Deferred.await(ready);
});
