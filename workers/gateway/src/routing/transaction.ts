import { Cause, Context, Effect, Option } from "effect";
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

export const transaction = <A>(
  {
    pool,
    generation,
    check,
  }: Pick<RouterOptions, "pool" | "generation" | "check">,
  work: Effect.Effect<A, unknown, SqlClient.SqlClient>
) =>
  Effect.gen(function* run() {
    const sql = yield* SqlClient.SqlClient;
    // Local to this execution, even when the same Effect is run again.
    const releases: (() => void)[] = [];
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
      return result;
    });
    return yield* sql
      .withTransaction(fenced)
      .pipe(
        Effect.sandbox,
        Effect.retry({ times: 3, while: serialized }),
        Effect.catch(Effect.failCause)
      );
  });
