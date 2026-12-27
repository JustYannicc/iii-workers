import assert from "node:assert/strict";

import { Cause } from "effect";
import { SqlError } from "effect/sql";
import { LeaseLost } from "iii-effect-adapters/generation";
import { DatabaseReadOnly } from "iii-effect-adapters/lease-look";
import { test } from "vitest";

import { generationFailure } from "../src/setup/generation-failure.ts";

const sqlFailure = (reason: SqlError.SqlError["reason"]) =>
  Cause.fail(new SqlError.SqlError({ reason }));

const connecting = (
  code: string | undefined,
  message = "PgConnection: Failed to connect"
) =>
  sqlFailure(
    new SqlError.ConnectionError({
      operation: "connect",
      message,
      cause: Object.assign(new Error("private detail"), { code }),
    })
  );
const answered = (code: string, operation = "connect") =>
  sqlFailure(
    new SqlError.UnknownError({ operation, cause: { code, severity: "FATAL" } })
  );

test.each([
  ["refused", connecting("ECONNREFUSED"), 75],
  ["no route to the host", connecting("EHOSTUNREACH"), 75],
  ["line reset", connecting("ECONNRESET"), 75],
  ["broken pipe", connecting("EPIPE"), 75],
  ["resolver without an answer", connecting("EAI_AGAIN"), 75],
  [
    "driver's own timeout",
    connecting(undefined, "PgConnection: Connection timed out"),
    75,
  ],
  [
    "cut during the login",
    connecting(undefined, "PgConnection: Connection closed during startup"),
    75,
  ],
  ["shutting down", answered("57P01"), 75],
  ["starting up", answered("57P03"), 75],
  ["no connection left", answered("53300"), 76],
  ["takes no writes", Cause.fail(new DatabaseReadOnly()), 75],
  ["ended during the query", answered("57P01", "query"), 74],
  ["name that does not exist", connecting("ENOTFOUND"), 1],
  ["untrusted certificate", connecting("DEPTH_ZERO_SELF_SIGNED_CERT"), 1],
  [
    "wrong name in the certificate",
    connecting("ERR_TLS_CERT_ALTNAME_INVALID"),
    1,
  ],
  [
    "server without TLS",
    connecting(undefined, "PgConnection: Server refused TLS"),
    1,
  ],
  ["database that does not exist", answered("3D000"), 1],
] as const)("%s", (_, cause, code) => {
  assert.equal(generationFailure(cause), code);
});

test("a lost lease stays lost, and mixed causes stop the check", () => {
  const offline = connecting("ECONNREFUSED");
  assert.equal(
    generationFailure(Cause.combine(offline, Cause.die("defect"))),
    1
  );
  assert.equal(
    generationFailure(Cause.combine(Cause.fail(new LeaseLost()), offline)),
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
