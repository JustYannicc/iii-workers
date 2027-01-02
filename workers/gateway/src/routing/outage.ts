// A write that a short database outage cut off is made again. PostgreSQL alone
// says whether an earlier try was saved: nothing here guesses it, and nothing
// that could reach a provider belongs in such a write.
import { Cause, Effect, Schedule, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { whenFresh } from "iii-effect-adapters/generation";
import type { Generation, LeaseLost } from "iii-effect-adapters/generation";
import { databaseAway } from "iii-effect-adapters/pool-database-away";

import { RoutingError } from "./types.ts";

const spacing = Schedule.spaced("250 millis");

/** Allows a write to be made again while the database is away. */
export interface Patience<A = never> {
  /** Whether another try may still start. */
  readonly open: () => boolean;
  /**
   * COMMIT went out and no answer came back, so this result may be saved. The
   * next try has to find out under the row lock the lost one held until its
   * end. Without this, such a write is never made again.
   */
  readonly unsure?: (value: A) => void;
}

/** What the owner of a write allows: how long, and to choose anew. */
export interface Persistence extends Pick<Patience, "open"> {
  /** The last try was not saved after all. Nothing of it is left. */
  readonly again: () => void;
}

const only = (cause: Cause.Cause<unknown>) => {
  const [reason] = cause.reasons;
  return cause.reasons.length === 1 &&
    reason !== undefined &&
    Cause.isFailReason(reason) &&
    SqlError.isSqlError(reason.error)
    ? reason.error
    : undefined;
};

const serverRefusal = Schema.is(
  Schema.Struct({
    severityUnlocalized: Schema.Literal("ERROR"),
    code: Schema.String.check(Schema.isPattern(/^[0-9A-Z]{5}$/u)),
  })
);

// A PostgreSQL rejection, including a serialization failure at COMMIT,
// rolls the attempt back. A lost connection can hide a successful commit.
export const rejected = (cause: Cause.Cause<unknown>) => {
  const error = only(cause);
  if (!error) {
    return false;
  }
  const { reason } = error;
  if (reason._tag !== "UnknownError") {
    return reason._tag !== "ConnectionError";
  }
  // PgClient marks a ROLLBACK command tag as a commit error. A deferred
  // trigger can also reject COMMIT with an unclassified SQLSTATE.
  const detail = reason.cause;
  return (
    reason.operation === "commit" ||
    (serverRefusal(detail) && detail.code !== "40003")
  );
};

// Nothing was sent. Settings that can never work, such as TLS ones, are
// connection errors too, but those fail while connecting.
export const unreachable = (cause: Cause.Cause<unknown>) => {
  const error = only(cause);
  return (
    error !== undefined &&
    (databaseAway(error) !== undefined ||
      (error.reason._tag === "ConnectionError" &&
        (error.reason.operation === "query" ||
          error.reason.operation === "acquireConnection")))
  );
};

// The hooks' own failures say nothing about the connection, on purpose. Only a
// server that still answers on it proves that this failure is no outage.
const sessionLost = SqlClient.SqlClient.use((sql) => sql`SELECT 1`).pipe(
  Effect.matchCause({
    onSuccess: () => false,
    onFailure: (cause) => !serverRefusal(only(cause)?.reason.cause),
  })
);

// A refusal of our own was decided on what the database answered.
const decided = (cause: Cause.Cause<unknown>) =>
  cause.reasons.some(
    (reason) =>
      Cause.isFailReason(reason) && reason.error instanceof RoutingError
  );

/** One write: its transaction, and whether its last failure was an outage. With
 * `lease` that transaction is one `leased` opens. */
export const outage = <A>(
  patience: Patience<A> | undefined,
  lease?: Generation
) => {
  const fresh = <B, E, R>(
    write: Effect.Effect<B, E, R>
  ): Effect.Effect<B, E | LeaseLost, R | SqlClient.SqlClient> =>
    lease ? whenFresh(lease, write) : write;
  let reached: "nothing" | "body" | "commit" = "nothing";
  let lost = false;
  let result: { readonly value: A } | undefined;
  const again = (cause: Cause.Cause<unknown>) => {
    if (!patience || Cause.hasInterrupts(cause)) {
      return false;
    }
    if (reached !== "commit") {
      return (
        (reached === "body" ? lost : unreachable(cause)) && patience.open()
      );
    }
    if (!patience.unsure || !result || rejected(cause)) {
      return false;
    }
    patience.unsure(result.value);
    return patience.open();
  };
  return {
    transaction: <E, R>(body: Effect.Effect<A, E, R>) =>
      Effect.gen(function* attempt() {
        const sql = yield* SqlClient.SqlClient;
        if (!patience) {
          return yield* fresh(sql.withTransaction(body));
        }
        reached = "nothing";
        lost = false;
        const write = sql.withTransaction(
          Effect.suspend(() => {
            reached = "body";
            return body;
          }).pipe(
            Effect.onError((cause) =>
              Cause.hasInterrupts(cause) || decided(cause) || !patience.open()
                ? Effect.void
                : sessionLost.pipe(
                    Effect.flatMap((gone) =>
                      Effect.sync(() => {
                        lost = gone;
                      })
                    )
                  )
            ),
            // The last action before the body is handed to COMMIT.
            Effect.tap((value) =>
              Effect.sync(() => {
                result = { value };
                reached = "commit";
              })
            )
          )
        );
        return yield* fresh(write);
      }),
    /** Takes a sandboxed write, so that a defect of a dead connection counts. */
    repeat: <E, R>(write: Effect.Effect<A, Cause.Cause<E>, R>) =>
      write.pipe(
        Effect.retry({ schedule: spacing, while: again }),
        Effect.catch(Effect.failCause)
      ),
  };
};

/** A transaction outside the router that outlasts a short outage. */
export const outlast = <A, E, R>(
  { open }: Pick<Patience, "open">,
  body: Effect.Effect<A, E, R>
) => {
  const attempts = outage<A>({ open });
  return attempts.repeat(Effect.sandbox(attempts.transaction(body)));
};
