import assert from "node:assert/strict";

import { Cause } from "effect";
import { SqlError } from "effect/sql";
import { LeaseLost } from "iii-effect-adapters/generation";
import { test } from "vitest";

import { generationFailure } from "../src/setup/generation-failure.ts";

const sqlFailure = (reason: SqlError.SqlError["reason"]) =>
  Cause.fail(new SqlError.SqlError({ reason }));

test("only a refused or timed-out connection identifies database unavailability", () => {
  const offline = sqlFailure(
    new SqlError.ConnectionError({
      operation: "connect",
      cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
    })
  );
  assert.equal(generationFailure(offline), 75);
  assert.equal(
    generationFailure(
      sqlFailure(
        new SqlError.ConnectionError({
          operation: "connect",
          message: "PgConnection: Connection timed out",
          cause: new Error("Connection timed out"),
        })
      )
    ),
    75
  );
  assert.equal(
    generationFailure(Cause.combine(offline, Cause.die("defect"))),
    1
  );
  assert.equal(generationFailure(Cause.fail(new LeaseLost())), 3);
});

test("a cancelled statement, a lock timeout and a broken query are inconclusive", () => {
  for (const reason of [
    new SqlError.StatementTimeoutError({ cause: { code: "57014" } }),
    new SqlError.LockTimeoutError({ cause: { code: "55P03" } }),
    new SqlError.ConnectionError({
      operation: "query",
      cause: { code: "ETIMEDOUT" },
    }),
  ]) {
    assert.equal(generationFailure(sqlFailure(reason)), 74);
  }
});

test("invalid settings, TLS and permission errors stop the probe without grace", () => {
  for (const reason of [
    new SqlError.ConnectionError({
      operation: "connect",
      cause: new Error("invalid database"),
    }),
    new SqlError.ConnectionError({
      operation: "connect",
      cause: { code: "CERT_HAS_EXPIRED" },
    }),
    new SqlError.AuthenticationError({ cause: { code: "28P01" } }),
    new SqlError.AuthorizationError({ cause: { code: "42501" } }),
  ]) {
    assert.equal(generationFailure(sqlFailure(reason)), 1);
  }
});
