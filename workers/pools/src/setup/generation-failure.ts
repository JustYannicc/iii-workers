import { Cause, Schema } from "effect";
import { SqlError } from "effect/sql";
import { LeaseLost } from "iii-effect-adapters/generation";

// The host treats 3 as definite loss, 74 as inconclusive and 75 as a
// connection failure. All other failures stop the check without retry.
const unreachable = Schema.is(
  Schema.Struct({
    code: Schema.Literals([
      "ECONNREFUSED",
      "ETIMEDOUT",
      "EHOSTUNREACH",
      "ENETUNREACH",
    ]),
  })
);

export const generationFailure = (
  cause: Cause.Cause<LeaseLost | SqlError.SqlError>
) => {
  const [only] = cause.reasons;
  if (cause.reasons.length !== 1 || !only || !Cause.isFailReason(only)) {
    return 1;
  }
  const { error } = only;
  if (error instanceof LeaseLost) {
    return 3;
  }
  if (!SqlError.isSqlError(error)) {
    return 1;
  }
  const { reason } = error;
  if (reason._tag !== "ConnectionError") {
    return error.isRetryable ? 74 : 1;
  }
  // The driver also wraps invalid connection settings and TLS errors as
  // ConnectionError. Only its own connect timeout or a network refusal
  // proves that this probe could not establish a database connection.
  if (reason.operation === "connect") {
    return reason.message === "PgConnection: Connection timed out" ||
      unreachable(reason.cause)
      ? 75
      : 1;
  }
  return 74;
};
