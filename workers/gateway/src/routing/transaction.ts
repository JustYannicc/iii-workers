import { Cause, Context, Effect, Exit, Fiber, Option, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import type { RouterOptions } from "./types.ts";

type Register = (release: () => void) => void;
type Owner = Pick<RouterOptions, "pool" | "generation">;

interface Attempt extends Owner {
  readonly connection: SqlClient.TransactionConnection.Service[0];
  readonly register: Register;
}

const current = Context.Reference<Attempt | null>("gateway/RouteAttempt", {
  defaultValue: () => null,
});

// Only a hook on this transaction's connection and generation participates.
// A standalone write (including a denial) has no routing retry.
export const onRouteRetry = (owner: Owner) =>
  Effect.gen(function* registerRetry() {
    const attempt = yield* current;
    if (
      attempt?.pool !== owner.pool ||
      attempt.generation !== owner.generation
    ) {
      return;
    }
    const sql = yield* SqlClient.SqlClient;
    const active = yield* Effect.serviceOption(sql.transactionService);
    return Option.isSome(active) && active.value[0] === attempt.connection
      ? attempt.register
      : undefined;
  });

const serialized = (cause: Cause.Cause<unknown>) => {
  const [only] = cause.reasons;
  return (
    cause.reasons.length === 1 &&
    only !== undefined &&
    Cause.isFailReason(only) &&
    SqlError.isSqlError(only.error) &&
    only.error.reason._tag === "SerializationError"
  );
};

export interface CommitObserver<A> {
  readonly pending: (value: A | undefined) => void;
  readonly committed: (value: A) => void;
}

// A PostgreSQL rejection, including a serialization failure at COMMIT,
// rolls the attempt back. A lost connection can hide a successful commit.
const serverRefusal = Schema.is(
  Schema.Struct({
    severityUnlocalized: Schema.Literal("ERROR"),
    code: Schema.String.check(Schema.isPattern(/^[0-9A-Z]{5}$/u)),
  })
);
const rejected = (cause: Cause.Cause<unknown>) => {
  const [only] = cause.reasons;
  if (
    cause.reasons.length !== 1 ||
    !only ||
    !Cause.isFailReason(only) ||
    !SqlError.isSqlError(only.error)
  ) {
    return false;
  }
  const { reason } = only.error;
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

export const transaction = <A>(
  {
    pool,
    generation,
    check,
  }: Pick<RouterOptions, "pool" | "generation" | "check">,
  work: Effect.Effect<A, unknown, SqlClient.SqlClient>,
  observer?: CommitObserver<A>
) =>
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    // Local to this execution, even when the same Effect is run again.
    const releases: (() => void)[] = [];
    let committing = false;
    const fenced = Effect.gen(function* fenced() {
      yield* check;
      // Only a fresh attempt after a definite rollback gets here again.
      // Never release on the last failure or before rechecking the lease.
      for (const release of releases.splice(0)) {
        release();
      }
      const active = yield* Effect.serviceOption(sql.transactionService);
      const attempt =
        Option.isSome(active) && active.value[1] === 0
          ? {
              pool,
              generation,
              connection: active.value[0],
              register: (release: () => void) => {
                releases.push(release);
              },
            }
          : null;
      const result = yield* Effect.provideService(work, current, attempt);
      yield* check;
      if (observer) {
        yield* sql.afterCommit(
          Effect.sync(() => {
            observer.committed(result);
          })
        );
        // Last action before handing the successful body to COMMIT.
        committing = true;
        observer.pending(result);
      }
      return result;
    });
    const write = sql.withTransaction(fenced);
    // Cancellation must still stop acquisition and the body. Once COMMIT
    // starts, let this attempt finish cleanup and read its own exit before
    // delivering cancellation. Otherwise interruption can hide a rejection.
    const observed = observer
      ? Effect.acquireUseRelease(
          Effect.forkChild(write),
          Fiber.join,
          (fiber) => {
            if (!committing) {
              return Fiber.interrupt(fiber);
            }
            return Effect.map(Fiber.await(fiber), (exit) => {
              committing = false;
              if (Exit.isFailure(exit) && rejected(exit.cause)) {
                observer.pending(undefined);
              }
            });
          }
        )
      : write;
    return yield* observed.pipe(
      Effect.sandbox,
      Effect.retry({ times: 3, while: serialized }),
      Effect.catch(Effect.failCause)
    );
  });
