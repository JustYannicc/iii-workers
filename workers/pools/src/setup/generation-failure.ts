import { Cause } from "effect";
import { SqlError } from "effect/sql";
import { LeaseLost } from "iii-effect-adapters/generation";
import { DatabaseReadOnly } from "iii-effect-adapters/lease-look";
import { databaseAway } from "iii-effect-adapters/pool-database-away";

// The host treats 3 as definite loss, 74 as inconclusive, 75 as a database
// that is away or takes no writes and 76 as one without a free connection for this login. All
// other failures stop the check without retry. No code extends the lease.
export const generationFailure = (
  cause: Cause.Cause<DatabaseReadOnly | LeaseLost | SqlError.SqlError>
) => {
  const [only] = cause.reasons;
  if (cause.reasons.length !== 1 || !only || !Cause.isFailReason(only)) {
    return 1;
  }
  const { error } = only;
  if (error instanceof LeaseLost) {
    return 3;
  }
  if (error instanceof DatabaseReadOnly) {
    return 75;
  }
  if (!SqlError.isSqlError(error)) {
    return 1;
  }
  const away = databaseAway(error);
  if (error.reason.operation === "connect") {
    if (away) {
      return away === "full" ? 76 : 75;
    }
    // The driver also wraps invalid connection settings and TLS errors as
    // ConnectionError. They need a person.
    return error.reason._tag !== "ConnectionError" && error.isRetryable
      ? 74
      : 1;
  }
  return away || error.isRetryable ? 74 : 1;
};
