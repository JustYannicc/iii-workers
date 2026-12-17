// A caller boundary for a private SqlClient. Keep driver diagnostics inside
// the boundary, including failures from acquisition and transaction cleanup.
import { Cause, Effect, ErrorReporter, References, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";

export class PrivateSqlError extends Schema.TaggedError<PrivateSqlError>()(
  "PrivateSqlError",
  {
    reason: Schema.Literals(["conflict", "invalid", "unavailable", "unknown"]),
    outcome: Schema.Literals(["rolled_back", "uncertain"]),
  }
) {}

const categories = {
  AuthenticationError: "unavailable",
  AuthorizationError: "unavailable",
  ConnectionError: "unavailable",
  ConstraintError: "invalid",
  DeadlockError: "conflict",
  LockTimeoutError: "unavailable",
  SerializationError: "conflict",
  SqlSyntaxError: "invalid",
  StatementTimeoutError: "unavailable",
  UniqueViolation: "invalid",
  UnknownError: "unknown",
} as const;

const sanitized = (error: SqlError.SqlError, aborted: boolean) => {
  const reason = categories[error.reason._tag];
  return new PrivateSqlError({
    reason,
    outcome: aborted && reason === "conflict" ? "rolled_back" : "uncertain",
  });
};

const isDomain = <E>(error: E): error is Exclude<E, SqlError.SqlError> =>
  !SqlError.isSqlError(error);

const protect = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  aborted: () => boolean
) =>
  effect.pipe(
    Effect.withTracerEnabled(false),
    Effect.provideService(References.CurrentLoggers, new Set()),
    Effect.provideService(ErrorReporter.CurrentErrorReporters, new Set()),
    Effect.catchCause(
      (
        cause
      ): Effect.Effect<
        never,
        PrivateSqlError | Exclude<E, SqlError.SqlError>
      > => {
        if (Cause.hasInterrupts(cause)) {
          return Effect.interrupt;
        }
        const [only] = cause.reasons;
        if (
          cause.reasons.length === 1 &&
          only !== undefined &&
          Cause.isFailReason(only)
        ) {
          if (SqlError.isSqlError(only.error)) {
            return Effect.fail(sanitized(only.error, aborted()));
          }
          if (isDomain(only.error)) {
            return Effect.fail(only.error);
          }
        }
        // A rollback failure may be a defect combined with the body's error.
        // Never unwrap the first failure or copy its annotations in that case.
        return Effect.fail(
          new PrivateSqlError({ reason: "unknown", outcome: "uncertain" })
        );
      }
    )
  );

/** Wrap the entire operation, including provision of the driver layer.
 * Only already-safe typed domain failures may cross this boundary unchanged.
 */
export const privateSql = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  protect(effect, () => false);

/** For a database-only transaction, without nested calls or afterCommit actions.
 * Report rollback for a body conflict only if cleanup did not itself fail.
 */
export const privateTransaction = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    let failedInBody = false;
    return protect(
      Effect.gen(function* transaction() {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql.withTransaction(
          effect.pipe(
            Effect.onError(() =>
              Effect.sync(() => {
                failedInBody = true;
              })
            )
          )
        );
      }),
      () => failedInBody
    );
  });
