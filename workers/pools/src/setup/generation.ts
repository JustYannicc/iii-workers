// Read only the live lease belonging to the task's own protected owner file.
import { PgClient } from "@effect/sql-pg";
import { Cause, Effect, Exit, Schema } from "effect";
import { SqlError } from "effect/sql";
import { LeaseLost, lookup } from "iii-effect-adapters/generation";

import { address, privateFile } from "./address.ts";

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

const failure = (cause: Cause.Cause<LeaseLost | SqlError.SqlError>) => {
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

const current = async () => {
  const pool = process.env.POOL_NAME;
  if (pool === undefined || !pool.trim() || process.argv.length !== 2) {
    return { code: 1 };
  }
  const owner = privateFile(process.env.POOL_OWNER_FILE, 128);
  if (!owner) {
    return { code: 1 };
  }
  const database = PgClient.layer({
    url: address(process.env.POOL_DATABASE_URL_FILE),
    maxConnections: 1,
    connectTimeout: "3 seconds",
    startupParameters: { statement_timeout: "3000" },
  });
  const result = await Effect.runPromiseExit(
    lookup(pool, owner).pipe(Effect.provide(database))
  );
  return Exit.isSuccess(result)
    ? { generation: result.value.generation }
    : { code: failure(result.cause) };
};

const result = await current().catch(() => ({ code: 1 }));
if ("code" in result) {
  console.error("No verified live generation for this task.");
  process.exitCode = result.code;
} else {
  console.log(result.generation);
}
