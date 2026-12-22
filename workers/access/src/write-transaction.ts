import { Cause, Clock, Effect, Exit, Option, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

import { DeniedError } from "./error.ts";

const unavailable = () => new DeniedError(503, "unavailable");
const unknown = () => new DeniedError(500, "outcome_unknown");

// PgConnection puts the server's ErrorResponse fields on the cause. A
// driver error, SQLSTATE 40003 or a broken connection proves no rollback.
const rejection = Schema.is(
  Schema.Struct({
    severityUnlocalized: Schema.Literal("ERROR"),
    code: Schema.String.check(
      Schema.isPattern(/^(?:23[A-Z0-9]{3}|40001|40P01|55P03|P0001)$/u)
    ),
  })
);

const rejected = ({ reason }: SqlError.SqlError, pending: boolean) => {
  // PgClient reserves this operation for a ROLLBACK tag in reply to COMMIT.
  if (
    pending &&
    reason._tag === "UnknownError" &&
    reason.operation === "commit"
  ) {
    return true;
  }
  return (
    reason.operation === "query" &&
    reason._tag !== "ConnectionError" &&
    rejection(reason.cause)
  );
};

const refusal = (
  cause: Cause.Cause<unknown>,
  pending: boolean,
  entered: boolean
) => {
  const [only] = cause.reasons;
  if (
    cause.reasons.length !== 1 ||
    !only ||
    !Cause.isFailReason(only) ||
    Cause.isTimeoutError(only.error)
  ) {
    return unknown();
  }
  const { error } = only;
  if (SqlError.isSqlError(error)) {
    return !entered || rejected(error, pending) ? unavailable() : unknown();
  }
  if (pending) {
    return unknown();
  }
  // The body failed and withTransaction completed rollback. Preserve a
  // domain refusal, including SCIM errors, without exposing SQL details.
  return error instanceof DeniedError && error.status !== 503
    ? error
    : unavailable();
};

const expires = Schema.is(Schema.Struct({ expiresAt: Schema.Finite }));
const budgetMs = 8000;

export type WritePurpose = "write" | "start" | "consume";

interface Attempt<A> {
  entered: boolean;
  pending: boolean;
  committed?: { value: A };
}

export const writeTransaction = <A>(
  body: Effect.Effect<A, unknown, SqlClient.SqlClient>,
  purpose: WritePurpose
) =>
  Effect.gen(function* observe() {
    const sql = yield* SqlClient.SqlClient;
    if (
      sql.driver !== "pg" ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      // A savepoint cannot acknowledge the enclosing transaction.
      return yield* Effect.fail(unknown());
    }
    const start = yield* Clock.monotonicTimeNanos;
    const observed: Attempt<A> = { entered: false, pending: false };
    const write = sql.withTransaction(
      Effect.gen(function* attempt() {
        observed.entered = true;
        const value = yield* body;
        yield* sql.afterCommit(
          Effect.sync(() => {
            observed.committed = { value };
          })
        );
        // The final fence passed. Only COMMIT can now decide this attempt.
        observed.pending = true;
        return value;
      })
    );
    const exit = yield* Effect.exit(write);
    if (Exit.hasInterrupts(exit)) {
      return yield* Effect.interrupt;
    }
    if (
      (yield* Clock.monotonicTimeNanos) - start >=
      BigInt(budgetMs) * 1_000_000n
    ) {
      return yield* Effect.fail(unknown());
    }
    const { committed } = observed;
    if (!committed) {
      return yield* Effect.fail(
        Exit.isFailure(exit)
          ? refusal(exit.cause, observed.pending, observed.entered)
          : unknown()
      );
    }
    if (Exit.isFailure(exit)) {
      // Recover only a lost local return. Never resume a sign-in start or
      // counter upload that would otherwise have stopped here.
      const [only] = exit.cause.reasons;
      if (
        purpose !== "write" ||
        exit.cause.reasons.length !== 1 ||
        !only ||
        !Cause.isDieReason(only) ||
        SqlError.isSqlError(only.defect) ||
        Cause.isTimeoutError(only.defect)
      ) {
        return yield* Effect.fail(unknown());
      }
    }
    const { value } = committed;
    if (expires(value) && value.expiresAt <= (yield* Clock.currentTimeMillis)) {
      return yield* Effect.fail(unknown());
    }
    return value;
  }).pipe(
    privateSql,
    Effect.timeout(budgetMs),
    Effect.mapError((failure) =>
      failure instanceof DeniedError ? failure : unknown()
    )
  );
