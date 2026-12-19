// Contracts for the functions of iii's `database` worker (0.6), as `engine::functions::info`
// describes them, the forms its values take on the wire, and its errors as Effect's `SqlError`.
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { SqlError } from "effect/sql";
import { CallFailed, defineFunction } from "iii-effect/contract";

/** The worker's connection name; omitted, the worker takes its sole connection, or `primary`. */
const Db = { db: Schema.optionalKey(Schema.String) };
// Parameters stay unchecked: they are whatever the statement was built with, see `toParam`.
const Params = Schema.Array(Schema.Unknown);
// Cells are whatever JSON the column held; SqlSchema and SqlModel decode the ones a caller reads.
const Cells = Schema.Record(Schema.String, Schema.Unknown);
// Row counts, limits and milliseconds, which the worker declares `uint64`.
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** One row of a result, keyed by column name. */
type Row = typeof Cells.Type;

const Read = Schema.Struct({
  /** Each column's declared type; empty for a computed column. */
  columns: Schema.Array(
    Schema.Struct({ name: Schema.String, type: Schema.String })
  ),
  row_count: Count,
  rows: Schema.Array(Cells),
  /** More rows existed past `max_rows`. */
  truncated: Schema.Boolean,
});

/** What a read returns. */
export type ReadResult = typeof Read.Type;

const Write = Schema.Struct({
  affected_rows: Count,
  /** INSERT only. */
  last_insert_id: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** The rows of a RETURNING clause, or of a SELECT sent here, with their keys sorted by name. */
  returned_rows: Schema.Array(Cells),
});

/** What a write returns. */
export type WriteResult = typeof Write.Type;

/** Refuses any statement that writes, with `inner_code: "READ_ONLY"`. */
export const query = defineFunction({
  description: "Run a read-only SQL query and return the result rows.",
  id: "database::query",
  input: Schema.Struct({
    ...Db,
    /** Load at most this many rows; `truncated` says whether more existed. */
    max_rows: Schema.optionalKey(Count),
    params: Params,
    sql: Schema.String,
    /** The worker's default is 30 seconds. On SQLite it does not stop the statement. */
    timeout_ms: Schema.optionalKey(Count),
  }),
  output: Read,
});

/** One statement per call; BEGIN, COMMIT and ROLLBACK are refused. */
export const execute = defineFunction({
  description:
    "Run a write statement; RETURNING rows come back in returned_rows.",
  id: "database::execute",
  input: Schema.Struct({ ...Db, params: Params, sql: Schema.String }),
  output: Write,
});

/**
 * Pins a connection until commit, rollback or `timeout_ms` (default 30 seconds, at most 5
 * minutes), when the worker rolls it back. On SQLite `serializable` is `BEGIN IMMEDIATE`.
 */
export const beginTransaction = defineFunction({
  description: "Open an interactive transaction.",
  id: "database::beginTransaction",
  input: Schema.Struct({
    ...Db,
    isolation: Schema.optionalKey(Schema.String),
    timeout_ms: Schema.optionalKey(Count),
  }),
  output: Schema.Struct({
    transaction: Schema.Struct({
      expires_at: Schema.String,
      id: Schema.String,
    }),
  }),
});

const InTransaction = Schema.Struct({
  params: Params,
  sql: Schema.String,
  transaction_id: Schema.String,
});

/** A read on the transaction's connection; no `max_rows`, no `timeout_ms`. */
export const transactionQuery = defineFunction({
  description: "Query rows inside an open transaction.",
  id: "database::transactionQuery",
  input: InTransaction,
  output: Read,
});

/** Refuses transaction control, SAVEPOINT and RELEASE included. */
export const transactionExecute = defineFunction({
  description: "Execute a write inside an open transaction.",
  id: "database::transactionExecute",
  input: InTransaction,
  output: Write,
});

const TransactionId = Schema.Struct({ transaction_id: Schema.String });

/** Fails with `TRANSACTION_NOT_FOUND` once the worker has rolled the transaction back. */
export const commitTransaction = defineFunction({
  description: "Commit an open SQL transaction.",
  id: "database::commitTransaction",
  input: TransactionId,
  output: Schema.Struct({ committed: Schema.Boolean }),
});

/** Fails with `TRANSACTION_NOT_FOUND` when the transaction already ended. */
export const rollbackTransaction = defineFunction({
  description: "Roll back an open SQL transaction.",
  id: "database::rollbackTransaction",
  input: TransactionId,
  output: Schema.Struct({ rolled_back: Schema.Boolean }),
});

/** Reads the driver's catalog; `kind` is `table` or `view`. */
export const listTables = defineFunction({
  description: "List every table and view in a database.",
  id: "database::listTables",
  input: Schema.Struct(Db),
  output: Schema.Struct({
    count: Count,
    tables: Schema.Array(
      Schema.Struct({ kind: Schema.String, name: Schema.String })
    ),
  }),
});

const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * A parameter in the form the worker binds: JSON has no bigint, date or bytes, so a bigint beyond
 * 2^53 travels as a decimal string, a date as ISO text and bytes as base64, all bound as TEXT (a
 * column of INTEGER affinity converts the string back; bytes stay text, not a BLOB). Booleans are
 * stored as 1 and 0, objects as JSON text.
 */
export const toParam = (value: unknown): unknown => {
  if (value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    // Text compares greater than every number in SQLite: `? > 4` with '3' is true.
    return value >= -SAFE && value <= SAFE ? Number(value) : value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value instanceof Uint8Array ? Base64.encode(value) : value;
};

/**
 * The rows of a read with the cells of declared `BLOB` columns decoded from the worker's
 * base64. A computed blob has no declared type and stays a base64 string.
 */
export const rowsOf = (result: ReadResult): readonly Row[] => {
  const blobs = result.columns
    .filter((column) => ["BLOB", "BYTEA"].includes(column.type.toUpperCase()))
    .map((column) => column.name);
  if (blobs.length === 0) {
    return result.rows;
  }
  return result.rows.map((row) => {
    const decoded = { ...row };
    for (const name of blobs) {
      const cell = decoded[name];
      if (typeof cell === "string") {
        decoded[name] = Result.getOrElse(Base64.decode(cell), () => cell);
      }
    }
    return decoded;
  });
};

const ErrorBody = Schema.Struct({
  /** `DRIVER_ERROR`, `TRANSACTION_NOT_FOUND`, `QUERY_TIMEOUT`, `POOL_TIMEOUT`, `UNKNOWN_DB`, … */
  code: Schema.String,
  driver: Schema.optionalKey(Schema.String),
  /** PostgreSQL SQLSTATE, MySQL server code, or SQLite error code name. */
  inner_code: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.optionalKey(Schema.String),
  failed_index: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});

/** The error the worker reported. */
type WorkerError = typeof ErrorBody.Type;

const decodeWorkerError = Schema.decodeUnknownOption(
  Schema.fromJsonString(ErrorBody)
);
const decodeWorkerErrorBody = Schema.decodeUnknownOption(ErrorBody);

// The worker's error body reaches the caller as JSON inside the message
// (`handler error: {"code":…}`); failures of the engine itself have none.
const workerError = (failed: CallFailed): WorkerError | undefined => {
  const start = failed.message.indexOf("{");
  return start === -1
    ? undefined
    : Option.getOrUndefined(decodeWorkerError(failed.message.slice(start)));
};

/** `database::query` refused the statement because it writes. */
export const isReadOnly = (failed: CallFailed) =>
  workerError(failed)?.inner_code === "READ_ONLY";

/** The transaction is no longer open: the worker rolled it back at its deadline, or it ended. */
export const isGone = (failed: CallFailed) =>
  workerError(failed)?.code === "TRANSACTION_NOT_FOUND";

/**
 * The call ended with an answer: the worker's own error, or no worker to run it. Anything else (a
 * timeout here, a lost connection) leaves open whether the worker ran it.
 */
export const isAnswered = (failed: CallFailed) =>
  failed.code === "function_not_found" || workerError(failed) !== undefined;

/** A write or commit that got no answer: it may still have been applied, so it is not retryable. */
export const toUnknownOutcome = (failed: CallFailed) =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: failed,
      message: `${failed.functionId} got no answer (${failed.code}: ${failed.message}); the write may have been applied`,
      operation: failed.functionId,
    }),
  });

interface ReasonProps {
  readonly cause: unknown;
  readonly message: string;
  readonly operation: string;
}
type Reason = (props: ReasonProps) => SqlError.SqlErrorReason;

const timedOut: Reason = (props) => new SqlError.StatementTimeoutError(props);
const unavailable: Reason = (props) => new SqlError.ConnectionError(props);
const locked: Reason = (props) => new SqlError.LockTimeoutError(props);
const authentication: Reason = (props) =>
  new SqlError.AuthenticationError(props);
const authorization: Reason = (props) => new SqlError.AuthorizationError(props);
const constraint: Reason = (props) => new SqlError.ConstraintError(props);
const unique: Reason = (props) =>
  new SqlError.UniqueViolation({ ...props, constraint: "unknown" });
const serialization: Reason = (props) => new SqlError.SerializationError(props);
const deadlock: Reason = (props) => new SqlError.DeadlockError(props);
const syntax: Reason = (props) => new SqlError.SqlSyntaxError(props);
const unknown: Reason = (props) => new SqlError.UnknownError(props);

// The engine's and the worker's error codes. A Map, so a code never reaches Object's prototype.
const byCode = new Map<string, Reason>([
  ["CONFIG_ERROR", unavailable],
  ["function_not_found", unavailable],
  ["POOL_TIMEOUT", unavailable],
  ["QUERY_TIMEOUT", timedOut],
  ["TIMEOUT", timedOut],
  [
    "TRANSACTION_NOT_FOUND",
    (props) =>
      new SqlError.ConnectionError({
        ...props,
        message:
          "the transaction is no longer open on the database worker: it timed out or already ended",
      }),
  ],
]);

// PostgreSQL's exact states override their two-character class where needed.
const postgresByCode = new Map<string, Reason>([
  ["23505", unique],
  ["40P01", deadlock],
  ["42501", authorization],
  // An undefined table or column says the store is not set up, not that a statement is wrong.
  ["42P01", unknown],
  ["42703", unknown],
]);
const postgresByClass = new Map<string, Reason>([
  ["23", constraint],
  ["28", authentication],
  ["3D", unavailable],
  ["40", serialization],
  ["42", syntax],
  ["55", locked],
  ["57", timedOut],
]);

// rusqlite error-code names and the worker's read-only refusal.
const sqliteByCode = new Map<string, Reason>([
  ["SQLITE_CONSTRAINT_UNIQUE", unique],
  ["SQLITE_CONSTRAINT_PRIMARYKEY", unique],
  ["SQLITE_CONSTRAINT_FOREIGNKEY", constraint],
  ["SQLITE_CONSTRAINT_NOTNULL", constraint],
  ["SQLITE_CONSTRAINT_CHECK", constraint],
  ["ConstraintViolation", constraint],
  ["READ_ONLY", authorization],
  ["CannotOpen", unavailable],
  ["DatabaseBusy", locked],
  ["DatabaseLocked", locked],
  ["PermissionDenied", authorization],
]);

// MySQL server error numbers are serialized as decimal strings.
const mysqlByCode = new Map<string, Reason>([
  ["1045", authentication],
  ["1049", unavailable],
  ["1129", unavailable],
  ["1130", authorization],
  ["1156", unavailable],
  ["1251", authentication],
  ["1698", authentication],
]);

// A SQLSTATE reaches the adapter whole (five characters) or already reduced to its class (two);
// either form maps by its class when no exact state does.
const postgresClass = (code: string): Reason | undefined =>
  code.length === 5 || code.length === 2
    ? postgresByClass.get(code.slice(0, 2))
    : undefined;

const driverCodeReason = (body: WorkerError): Reason | undefined => {
  const code = body.inner_code;
  if (code === undefined || code === null) {
    return undefined;
  }
  switch (body.driver) {
    case "postgres": {
      return postgresByCode.get(code) ?? postgresClass(code);
    }
    case "sqlite": {
      return sqliteByCode.get(code);
    }
    case "mysql": {
      return mysqlByCode.get(code);
    }
    case undefined: {
      return (
        postgresByCode.get(code) ??
        postgresClass(code) ??
        sqliteByCode.get(code) ??
        mysqlByCode.get(code)
      );
    }
    default: {
      return undefined;
    }
  }
};

const reasonFromBody = (body: WorkerError): Reason | undefined =>
  byCode.get(body.code) ?? driverCodeReason(body);

// Only these calls acquire a fresh connection. A PostgreSQL pool refusal has no SQLSTATE.
const acquires = new Set<string>([query.id, execute.id, beginTransaction.id]);

const reasonOf = (failed: CallFailed): SqlError.SqlErrorReason => {
  const body = workerError(failed);
  const props = {
    cause: failed,
    message: body?.message ?? failed.message,
    operation: failed.functionId,
  };
  const callReason = byCode.get(failed.code);
  if (callReason !== undefined) {
    return callReason(props);
  }
  const bodyReason = body === undefined ? undefined : reasonFromBody(body);
  if (bodyReason !== undefined) {
    return bodyReason(props);
  }
  if (
    failed.code === "invocation_failed" &&
    failed.message.startsWith("handler error: {") &&
    acquires.has(failed.functionId) &&
    body?.code === "DRIVER_ERROR" &&
    body.driver === "postgres" &&
    body.inner_code === null &&
    body.message === "pool connection failed (network)"
  ) {
    return unavailable(props);
  }
  return new SqlError.UnknownError(props);
};

/**
 * An error nested in the result of `database::transaction` or `database::executeBatch`.
 * The worker returns this envelope instead of throwing when a statement fails.
 */
export interface TransactionErrorResult {
  readonly committed: false;
  readonly error: unknown;
  readonly failed_index?: number | undefined;
}

const isTransactionErrorResult = (
  cause: unknown
): cause is TransactionErrorResult =>
  typeof cause === "object" &&
  cause !== null &&
  "committed" in cause &&
  cause.committed === false &&
  "error" in cause &&
  cause.error !== undefined;

/**
 * The code the database worker reported for this failure (its `inner_code`: a PostgreSQL SQLSTATE
 * or bare class, a MySQL server code, an SQLite code name), or `undefined` when it reported none.
 * Only what crossed the worker's boundary, never read from message text.
 */
export const databaseCode = (error: SqlError.SqlError): string | undefined => {
  const { cause } = error.reason;
  if (cause instanceof CallFailed) {
    return workerError(cause)?.inner_code ?? undefined;
  }
  if (isTransactionErrorResult(cause)) {
    return (
      Option.getOrUndefined(decodeWorkerErrorBody(cause.error))?.inner_code ??
      undefined
    );
  }
  return undefined;
};

/** A failed call as Effect's `SqlError`, the `CallFailed` kept as the reason's cause. */
export const toSqlError = (failed: CallFailed) =>
  new SqlError.SqlError({ reason: reasonOf(failed) });

/** Maps the worker error object returned by an atomic transaction or batch. */
export const toSqlErrorFromTransactionResult = (
  result: TransactionErrorResult,
  operation: string
) => {
  const body = Option.getOrUndefined(decodeWorkerErrorBody(result.error));
  const props = {
    cause: result,
    message:
      body?.message ??
      "the database worker returned an unrecognized transaction error",
    operation,
  };
  return new SqlError.SqlError({
    reason:
      (body === undefined ? undefined : reasonFromBody(body)?.(props)) ??
      new SqlError.UnknownError(props),
  });
};
