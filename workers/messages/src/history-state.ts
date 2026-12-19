// Whether the message history is on, and whether it can be used now. It is on only when the hub's
// environment names a connection (MESSAGES_DATABASE); off, it is never built: no SQL client, no
// tables, nothing asked of the database worker, and every use of the store refuses as the history
// off. On, the hub starts and serves without its database: the tables are created in the
// background, tried again with capped exponential backoff (historyRetrySeconds doubling up to
// historyRetryMostSeconds, read on every try), and the store is used only once that worked. Every
// use of the store goes through `stored`, which refuses before the migration worked and remembers
// the kind of the last failure that says the store is away, so messages::backends::list can say
// why. Only kinds are kept and said, and the code of an undefined table or column (42P01, 42703),
// which reads as the store away: PostgreSQL's own message can quote a row. Every other class-42
// code is a statement that is wrong, and stays a failure.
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
import { SqlClient, SqlError } from "effect/sql";
import type { Migrator } from "effect/sql";
import { sayingChanges } from "iii-effect";
import { databaseCode } from "iii-effect-adapters/sql-client";

import { DATABASE } from "./environment.ts";
import { BackendUnavailable } from "./model.ts";
import { settings } from "./settings.ts";
import { migrate, whatFailed } from "./store.ts";

/** Where the history stands: its tables made or not, and the last failure that said it is away. */
export interface Availability {
  readonly migrated: boolean;
  readonly failed: string | undefined;
}

/** The history on: the connection it is kept in, where it stands, and its client. */
export interface HistoryOn {
  readonly on: true;
  /** The `database` worker's connection, as MESSAGES_DATABASE names it. */
  readonly connection: string;
  readonly now: Ref.Ref<Availability>;
  /** Done once the tables exist. */
  readonly ready: Deferred.Deferred<true>;
  /** Only `stored` hands it out, once the tables exist. */
  readonly sql: SqlClient.SqlClient;
}

/** The history off: nothing of it was built. */
export interface HistoryOff {
  readonly on: false;
}

export class HistoryState extends Context.Service<
  HistoryState,
  HistoryOn | HistoryOff
>()("messages/HistoryState") {}

/** Why the history is off, as messages::backends::list and every refusal say it. */
export const OFF_REASON = `history is off: ${DATABASE} is not set`;

/** The history's state while it is off. */
export const historyOffLayer = Layer.succeed(HistoryState, { on: false });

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

/**
 * The database codes that say the store is not set up (an undefined table, an undefined column),
 * the only codes the status names: any other code, and the database's own message, can say more.
 */
const NOT_SET_UP = new Set(["42P01", "42703"]);

/** A failure of the store in words that hold nothing stored, naming only a code of NOT_SET_UP. */
const whyFailed = (failed: SqlError.SqlError | Schema.SchemaError): string => {
  const code = failed._tag === "SqlError" ? databaseCode(failed) : undefined;
  return code !== undefined && NOT_SET_UP.has(code)
    ? `history is away (database code ${code})`
    : whatFailed(failed);
};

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

/** The history off: no read or write of the store can be made. */
export const historyOff = () =>
  new BackendUnavailable({ backend: HISTORY, reason: OFF_REASON });

/** Whether the hub's environment turned the history on. */
export const historyIsOn = Effect.gen(function* asking() {
  const history = yield* HistoryState;
  return history.on;
});

const NOT_YET = "its tables are not created yet";

/** The history once its tables exist; fails as `historyOff`, or as `historyAway` until then. */
export const whenUsable = Effect.gen(function* checking() {
  const history = yield* HistoryState;
  if (!history.on) {
    return yield* historyOff();
  }
  const at = yield* Ref.get(history.now);
  if (!at.migrated) {
    return yield* historyAway(at.failed ?? NOT_YET);
  }
  return history;
});

/**
 * What messages::backends::list says of the history: up, off, or away on its connection and why.
 * The shape stays `{ available, reason? }`: callers read `available: false` with the reason.
 */
export const availability = Effect.gen(function* reading() {
  const history = yield* HistoryState;
  if (!history.on) {
    return { available: false, reason: OFF_REASON };
  }
  const at = yield* Ref.get(history.now);
  if (at.migrated && at.failed === undefined) {
    return { available: true };
  }
  return {
    available: false,
    reason: `history unavailable on connection "${history.connection}": ${at.failed ?? NOT_YET}`,
  };
});

/**
 * Runs `effect` on the store once its tables exist, with the history's SqlClient. A failure is a
 * `BackendUnavailable` of the history naming only its kind; one that says the store is away is
 * remembered for the status, and the next statement that works forgets it. Off, it fails as
 * `historyOff` and runs nothing.
 */
export const stored = <A, E extends SqlError.SqlError | Schema.SchemaError, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* using() {
    const { now, sql } = yield* whenUsable;
    return yield* effect.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.tap(() =>
        Ref.update(now, (at) =>
          at.failed === undefined ? at : { ...at, failed: undefined }
        )
      ),
      Effect.tapError((failed) =>
        saysAway(failed)
          ? Ref.update(now, (at) => ({ ...at, failed: whyFailed(failed) }))
          : Effect.void
      ),
      Effect.mapError((failed) =>
        saysAway(failed)
          ? historyAway(whyFailed(failed))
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
    return whyFailed(failed);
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
 * The history on `connection`, its tables made in the background on the SqlClient the layer is
 * given. `onReady` runs once they exist (the backfill, to read again what arrived while the store
 * was away); its failure is said and left to the next scheduled run.
 */
export const historyLayer = <E, R>(
  connection: string,
  onReady: Effect.Effect<unknown, E, R>
) =>
  Layer.effect(HistoryState)(
    Effect.gen(function* starting() {
      const sql = yield* SqlClient.SqlClient;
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
      return { connection, now, on: true, ready, sql } as const;
    })
  );

/** Waits until the history's tables exist; fails as `historyOff` when it is off. */
export const historyReady = Effect.gen(function* waiting() {
  const history = yield* HistoryState;
  if (!history.on) {
    return yield* historyOff();
  }
  yield* Deferred.await(history.ready);
});
