// iii's `database` worker in memory for tests: its functions served as ordinary `implement`s that
// run the SQL in node:sqlite, with the worker's wire forms, errors and transaction deadlines.
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SQLInputValue } from "node:sqlite";

import { Effect } from "effect";
import { Base64 } from "effect/encoding";
import { implement, serve } from "iii-effect";

import * as Database from "../../src/database.ts";

/** One call the stand-in received. */
export interface Call {
  readonly id: string;
  readonly input: Readonly<Record<string, unknown>>;
}

/** Fail as the worker does: its error as JSON in the message of the failed call. */
export const refuse = (body: Record<string, unknown>) =>
  Effect.die(new Error(`handler error: ${JSON.stringify(body)}`));

// rusqlite's names for SQLite's primary result codes, as the worker reports them.
const innerCodes: Record<number, string> = {
  19: "ConstraintViolation",
  5: "DatabaseBusy",
  6: "DatabaseLocked",
};

const driverError = (error: unknown, readOnly: boolean) => {
  const errcode =
    error instanceof Error &&
    "errcode" in error &&
    typeof error.errcode === "number"
      ? error.errcode % 256
      : 1;
  if (readOnly && errcode === 8) {
    return {
      code: "DRIVER_ERROR",
      inner_code: "READ_ONLY",
      message: "database::query only runs read-only SQL",
    };
  }
  return {
    code: "DRIVER_ERROR",
    inner_code: innerCodes[errcode] ?? "Unknown",
    message: error instanceof Error ? error.message : String(error),
  };
};

const attempt = <A>(run: () => A, readOnly = false) =>
  Effect.try({ catch: (error) => driverError(error, readOnly), try: run }).pipe(
    Effect.catch(refuse)
  );

// JSON params as the worker binds them: booleans as 1 and 0, objects as their JSON text.
const bind = (params: readonly unknown[]): SQLInputValue[] =>
  params.map((param) => {
    if (typeof param === "boolean") {
      return Number(param);
    }
    return param === null ||
      typeof param === "number" ||
      typeof param === "string"
      ? param
      : JSON.stringify(param);
  });

// Cells as the worker sends them: bytes in base64; a write's rows with their keys sorted.
const cells = (
  row: Record<string, unknown>,
  sorted = false
): Record<string, unknown> => {
  const entries = Object.entries(row).map(([name, cell]): [string, unknown] => [
    name,
    cell instanceof Uint8Array ? Base64.encode(cell) : cell,
  ]);
  return Object.fromEntries(
    sorted ? entries.toSorted(([a], [b]) => a.localeCompare(b)) : entries
  );
};

const read = (
  conn: DatabaseSync,
  sql: string,
  params: readonly unknown[],
  max?: number
) => {
  const statement = conn.prepare(sql);
  const all = statement.all(...bind(params));
  const rows = max === undefined ? all : all.slice(0, max);
  return {
    columns: statement
      .columns()
      .map(({ name, type }) => ({ name, type: type ?? "" })),
    row_count: rows.length,
    rows: rows.map((row) => cells(row)),
    truncated: rows.length < all.length,
  };
};

const write = (conn: DatabaseSync, sql: string, params: readonly unknown[]) => {
  const statement = conn.prepare(sql);
  if (statement.columns().length > 0) {
    const rows = statement.all(...bind(params));
    return {
      affected_rows: rows.length,
      returned_rows: rows.map((row) => cells(row, true)),
    };
  }
  // As bigints: a rowid past 2^53 (cluster's snowflake ids) is exact; as a number, run() rounds it
  // on Node 24 and refuses it on Node 26.
  statement.setReadBigInts(true);
  const { changes, lastInsertRowid } = statement.run(...bind(params));
  return {
    affected_rows: Number(changes),
    last_insert_id: /^\s*insert/iu.test(sql) ? String(lastInsertRowid) : null,
    returned_rows: [],
  };
};

// Removed when the test file's process exits, after every test of it.
const folder = mkdtempSync(path.join(tmpdir(), "sql-client-"));
process.once("exit", () => {
  rmSync(folder, { force: true, recursive: true });
});

/**
 * The worker's functions on a fresh SQLite file: reads on a query-only connection, one connection
 * per transaction. `calls` records what arrived; `main` reads the file directly; `open` holds the
 * transactions still open.
 */
export const databaseInMemory = () => {
  const file = path.join(folder, `${randomUUID()}.db`);
  const main = new DatabaseSync(file);
  main.exec("PRAGMA journal_mode = WAL");
  // The worker reads in a read-only transaction: a write fails with SQLITE_READONLY.
  const reader = new DatabaseSync(file);
  reader.exec("PRAGMA query_only = ON");
  const calls: Call[] = [];
  const open = new Map<string, { conn: DatabaseSync; expires: number }>();
  const seen = (id: string, input: object) =>
    Effect.sync(() => calls.push({ id, input: { ...input } }));
  // The worker rolls back a transaction whose deadline passed and forgets it.
  const pinned = (id: string) => {
    const transaction = open.get(id);
    if (transaction !== undefined && transaction.expires > Date.now()) {
      return Effect.succeed(transaction.conn);
    }
    transaction?.conn.exec("ROLLBACK");
    transaction?.conn.close();
    open.delete(id);
    return refuse({ code: "TRANSACTION_NOT_FOUND", transaction_id: id });
  };
  const end = (id: string, sql: string) =>
    Effect.flatMap(pinned(id), (conn) =>
      Effect.sync(() => {
        conn.exec(sql);
        conn.close();
        open.delete(id);
      })
    );
  const layer = serve(
    implement(Database.query, (input) =>
      Effect.andThen(
        seen("database::query", input),
        attempt(
          () => read(reader, input.sql, input.params, input.max_rows),
          true
        )
      )
    ),
    implement(Database.execute, (input) =>
      Effect.andThen(
        seen("database::execute", input),
        attempt(() => write(main, input.sql, input.params))
      )
    ),
    implement(Database.beginTransaction, (input) =>
      Effect.andThen(
        seen("database::beginTransaction", input),
        attempt(() => {
          const conn = new DatabaseSync(file);
          conn.exec("BEGIN IMMEDIATE");
          const id = randomUUID();
          const expires = Date.now() + (input.timeout_ms ?? 30_000);
          open.set(id, { conn, expires });
          return {
            transaction: { expires_at: new Date(expires).toISOString(), id },
          };
        })
      )
    ),
    implement(Database.transactionQuery, (input) =>
      Effect.andThen(
        seen("database::transactionQuery", input),
        Effect.flatMap(pinned(input.transaction_id), (conn) =>
          attempt(() => read(conn, input.sql, input.params))
        )
      )
    ),
    implement(Database.transactionExecute, (input) =>
      Effect.andThen(
        seen("database::transactionExecute", input),
        /^\s*(?:begin|commit|end|rollback|savepoint|release)\b/iu.test(
          input.sql
        )
          ? refuse({
              code: "INVALID_PARAM",
              message: "transaction-control SQL is not allowed",
            })
          : Effect.flatMap(pinned(input.transaction_id), (conn) =>
              attempt(() => write(conn, input.sql, input.params))
            )
      )
    ),
    implement(Database.commitTransaction, (input) =>
      Effect.andThen(
        seen("database::commitTransaction", input),
        Effect.as(end(input.transaction_id, "COMMIT"), { committed: true })
      )
    ),
    implement(Database.rollbackTransaction, (input) =>
      Effect.andThen(
        seen("database::rollbackTransaction", input),
        Effect.as(end(input.transaction_id, "ROLLBACK"), { rolled_back: true })
      )
    )
  );
  return { calls, layer, main, open };
};
