import assert from "node:assert/strict";

import { CallFailed } from "iii-effect";
import { test } from "vitest";

import * as Database from "../src/database.ts";

const mappings = [
  ["sqlite", "SQLITE_CONSTRAINT_UNIQUE", "UniqueViolation"],
  ["sqlite", "SQLITE_CONSTRAINT_PRIMARYKEY", "UniqueViolation"],
  ["sqlite", "SQLITE_CONSTRAINT_FOREIGNKEY", "ConstraintError"],
  ["sqlite", "SQLITE_CONSTRAINT_NOTNULL", "ConstraintError"],
  ["sqlite", "SQLITE_CONSTRAINT_CHECK", "ConstraintError"],
  ["sqlite", "ConstraintViolation", "ConstraintError"],
  ["sqlite", "READ_ONLY", "AuthorizationError"],
  ["sqlite", "CannotOpen", "ConnectionError"],
  ["sqlite", "DatabaseBusy", "LockTimeoutError"],
  ["sqlite", "DatabaseLocked", "LockTimeoutError"],
  ["sqlite", "PermissionDenied", "AuthorizationError"],
  ["postgres", "23502", "ConstraintError"],
  ["postgres", "23503", "ConstraintError"],
  ["postgres", "23505", "UniqueViolation"],
  ["postgres", "23514", "ConstraintError"],
  ["postgres", "28P01", "AuthenticationError"],
  ["postgres", "3D000", "ConnectionError"],
  ["postgres", "40001", "SerializationError"],
  ["postgres", "40P01", "DeadlockError"],
  ["postgres", "42501", "AuthorizationError"],
  ["postgres", "42601", "SqlSyntaxError"],
  ["postgres", "55P03", "LockTimeoutError"],
  ["postgres", "57014", "StatementTimeoutError"],
  ["postgres", "42P01", "UnknownError"],
  ["postgres", "42703", "UnknownError"],
  ["mysql", "1045", "AuthenticationError"],
  ["mysql", "1049", "ConnectionError"],
  ["mysql", "1129", "ConnectionError"],
  ["mysql", "1130", "AuthorizationError"],
  ["mysql", "1156", "ConnectionError"],
  ["mysql", "1251", "AuthenticationError"],
  ["mysql", "1698", "AuthenticationError"],
] as const;

const driverError = (driver: string, inner_code: string, message: string) => ({
  code: "DRIVER_ERROR",
  driver,
  inner_code,
  message,
});

/** The error body the database worker reports. */
interface WorkerErrorBody {
  readonly code: string;
  readonly driver?: string;
  readonly inner_code: string | null;
  readonly message: string;
}

const thrown = (body: WorkerErrorBody) =>
  new CallFailed({
    code: "invocation_failed",
    functionId: "database::execute",
    message: `handler error: ${JSON.stringify(body)}`,
  });

test("driver codes map the same through thrown and transaction or batch errors", () => {
  for (const [driver, inner_code, expected] of mappings) {
    const body = driverError(
      driver,
      inner_code,
      `failure with driver code ${inner_code}`
    );
    const callFailed = thrown(body);
    const direct = Database.toSqlError(callFailed);
    assert.equal(direct.reason._tag, expected, `${driver} ${inner_code}`);
    assert.equal(direct.reason.cause, callFailed);

    const result: Database.TransactionErrorResult = {
      committed: false,
      error: { ...body, failed_index: 2 },
      failed_index: 2,
    };
    const batched = Database.toSqlErrorFromTransactionResult(
      result,
      "database::executeBatch"
    );
    assert.equal(batched.reason._tag, expected, `${driver} ${inner_code}`);
    assert.equal(batched.reason.cause, result);

    if (expected === "UniqueViolation") {
      assert.equal(
        direct.reason._tag === "UniqueViolation" && direct.reason.constraint,
        "unknown"
      );
      assert.equal(
        batched.reason._tag === "UniqueViolation" && batched.reason.constraint,
        "unknown"
      );
    }
  }
});

test("unrecognized inner codes become UnknownError on both paths", () => {
  for (const [driver, inner_code] of [
    ["sqlite", "SQLITE_IOERR"],
    ["postgres", "99999"],
    ["mysql", "9999"],
  ] as const) {
    const body = driverError(
      driver,
      inner_code,
      "duplicate key violates unique constraint"
    );
    assert.equal(Database.toSqlError(thrown(body)).reason._tag, "UnknownError");
    assert.equal(
      Database.toSqlErrorFromTransactionResult(
        {
          committed: false,
          error: { ...body, failed_index: 0 },
          failed_index: 0,
        },
        "database::transaction"
      ).reason._tag,
      "UnknownError"
    );
  }
});

test("message text does not override a driver code", () => {
  const constraint = Database.toSqlError(
    thrown(
      driverError(
        "sqlite",
        "ConstraintViolation",
        "UNIQUE constraint failed: records.id"
      )
    )
  );
  assert.equal(constraint.reason._tag, "ConstraintError");

  const unknown = Database.toSqlError(
    thrown(
      driverError(
        "postgres",
        "99999",
        "duplicate key violates unique constraint"
      )
    )
  );
  assert.equal(unknown.reason._tag, "UnknownError");
});

test("a PostgreSQL state maps by its class whether it arrives whole or as its class, with or without the driver named", () => {
  const cases = [
    ["42804", "SqlSyntaxError"],
    ["42601", "SqlSyntaxError"],
    ["42", "SqlSyntaxError"],
    ["42501", "AuthorizationError"],
    ["42P01", "UnknownError"],
    ["42703", "UnknownError"],
    ["23P01", "ConstraintError"],
    ["23", "ConstraintError"],
    ["28000", "AuthenticationError"],
    ["28", "AuthenticationError"],
    ["3D", "ConnectionError"],
    ["40", "SerializationError"],
    ["55", "LockTimeoutError"],
    ["57", "StatementTimeoutError"],
    ["22", "UnknownError"],
    ["22P02", "UnknownError"],
    ["4", "UnknownError"],
  ] as const;
  for (const named of [true, false]) {
    for (const [inner_code, expected] of cases) {
      // Text that would mislead a reader of the message: the code alone decides.
      const message = "duplicate key value violates unique constraint";
      const body = named
        ? { code: "DRIVER_ERROR", driver: "postgres", inner_code, message }
        : { code: "DRIVER_ERROR", inner_code, message };
      const label = `${named ? "postgres" : "no driver"} ${inner_code}`;
      const callFailed = new CallFailed({
        code: "invocation_failed",
        functionId: "database::execute",
        message: `handler error: ${JSON.stringify(body)}`,
      });
      assert.equal(
        Database.toSqlError(callFailed).reason._tag,
        expected,
        label
      );
      assert.equal(
        Database.toSqlErrorFromTransactionResult(
          {
            committed: false,
            error: { ...body, failed_index: 0 },
            failed_index: 0,
          },
          "database::transaction"
        ).reason._tag,
        expected,
        label
      );
    }
  }
});

const inTransaction = (
  body: WorkerErrorBody
): Database.TransactionErrorResult => ({
  committed: false,
  error: { ...body, failed_index: 0 },
  failed_index: 0,
});

test("databaseCode returns the code the worker reported, thrown or in a transaction's result", () => {
  for (const inner_code of [
    "42P01",
    "42703",
    "42601",
    "42",
    "SQLITE_IOERR",
    "1045",
  ]) {
    for (const body of [
      driverError("postgres", inner_code, "relation does not exist"),
      { code: "DRIVER_ERROR", inner_code, message: "relation does not exist" },
    ]) {
      assert.equal(
        Database.databaseCode(Database.toSqlError(thrown(body))),
        inner_code
      );
      assert.equal(
        Database.databaseCode(
          Database.toSqlErrorFromTransactionResult(
            inTransaction(body),
            "database::transaction"
          )
        ),
        inner_code
      );
    }
  }
});

test("databaseCode is undefined when the worker reported no code, whatever the message says", () => {
  const inText = new CallFailed({
    code: "invocation_failed",
    functionId: "database::query",
    message: 'handler error: SQLSTATE 42P01 relation "messages" does not exist',
  });
  assert.equal(Database.databaseCode(Database.toSqlError(inText)), undefined);
  assert.equal(
    Database.databaseCode(Database.toUnknownOutcome(inText)),
    undefined
  );
  const noCode = thrown({
    code: "DRIVER_ERROR",
    driver: "postgres",
    inner_code: null,
    message: "SQLSTATE 42P01",
  });
  assert.equal(Database.databaseCode(Database.toSqlError(noCode)), undefined);
  assert.equal(
    Database.databaseCode(
      Database.toSqlErrorFromTransactionResult(
        { committed: false, error: "SQLSTATE 42P01" },
        "database::transaction"
      )
    ),
    undefined
  );
});
