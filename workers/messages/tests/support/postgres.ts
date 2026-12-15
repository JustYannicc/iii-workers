// iii's `database` worker on PostgreSQL, for the history's tests: its functions served over one
// PGlite (PostgreSQL in WebAssembly) per test, answering in the worker's wire forms. BIGINT and
// NUMERIC come back as exact decimal strings, JSON and JSONB as JSON, BYTEA as base64; reads run
// in a read-only transaction, so a write sent to `database::query` fails with 25006 as it does
// there; failures carry the SQLSTATE as `inner_code` and the server's message with its detail.
//
// It binds as strictly as the worker's driver can: the worker prepares each statement, PostgreSQL
// names each parameter's type, and the worker writes a JSON number as an integer, a string as
// text, an array or object as JSON, whatever type was asked for. One that does not fit is written
// wrongly there (a decimal string as a BIGINT reads back as another number), so here it is
// refused outright, and every parameter is kept in `bound` with the type it was bound as.
//
// What PGlite does not show: the worker's own binary encoding. A statement that passes here still
// needs one round trip on the real worker. And it is one session: a transaction holds it until it
// ends, so statements from elsewhere wait for their turn instead of racing it.
import { randomUUID } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import type { PGliteInterface } from "@electric-sql/pglite";
import { Effect, Option, Schema, Semaphore } from "effect";
import { implement, serve } from "iii-effect";

import * as Database from "./database-contracts.ts";

/** One parameter as it reached the stand-in, and the type PostgreSQL bound it as. */
export interface Bound {
  readonly sql: string;
  readonly type: string;
  readonly value: unknown;
}

/** A failure as the worker reports it. */
interface WorkerError {
  readonly code: string;
  readonly inner_code?: string;
  readonly message: string;
}

/** What PGlite throws for a statement PostgreSQL refused. */
const PgFailure = Schema.Struct({
  code: Schema.String,
  detail: Schema.optional(Schema.String),
  message: Schema.String,
});
const pgFailure = Schema.decodeUnknownOption(PgFailure);

/** A row as the worker sends it: JSON values by column name. */
type Row = Readonly<Record<string, Schema.Json>>;
const decodeRows = Schema.decodeUnknownSync(
  Schema.Array(Schema.Record(Schema.String, Schema.Json))
);
// The wire carries JSON: a parameter that is not JSON never reaches the worker.
const decodeParams = Schema.decodeUnknownOption(Schema.Array(Schema.Json));

/** Fail as the worker does: its error as JSON in the message of the failed call. */
const refuse = (body: WorkerError) =>
  Effect.die(new Error(`handler error: ${JSON.stringify(body)}`));

/** Runs a PGlite call; a refusal of PostgreSQL's as the worker reports it. */
const pg = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({
    catch: (error): WorkerError =>
      Option.match(pgFailure(error), {
        onNone: () => ({ code: "DRIVER_ERROR", message: String(error) }),
        onSome: (failure) => ({
          code: "DRIVER_ERROR",
          inner_code: failure.code,
          message:
            failure.detail === undefined
              ? failure.message
              : `${failure.message}; detail: ${failure.detail}`,
        }),
      }),
    try: work,
  });

// PGlite takes seconds to start, so one starts as the test file loads; a copy of it takes about
// one, and each test gets its own.
const template = await PGlite.create();
const fresh = async (): Promise<PGliteInterface> => await template.clone();

type Kind = "bool" | "float" | "int" | "json" | "text";

/** The types a JSON value binds as in the worker, by the type PostgreSQL asked for. */
const FITS = new Map<Kind, readonly string[]>([
  ["bool", ["bool"]],
  ["float", ["float4", "float8"]],
  ["int", ["int2", "int4", "int8", "float4", "float8"]],
  ["json", ["json", "jsonb"]],
  ["text", ["text", "varchar", "bpchar", "name", "unknown", "json"]],
]);

const isBool = Schema.is(Schema.Boolean);
const isInt = Schema.is(Schema.Int);
const isFinite = Schema.is(Schema.Finite);
const isText = Schema.is(Schema.String);

const kindOf = (value: Schema.Json): Kind => {
  if (isBool(value)) {
    return "bool";
  }
  if (isInt(value)) {
    return "int";
  }
  if (isFinite(value)) {
    return "float";
  }
  return isText(value) ? "text" : "json";
};

const fits = (value: Schema.Json, type: string) =>
  value === null || (FITS.get(kindOf(value)) ?? []).includes(type);

/** A parameter as PGlite takes it: JSON as its text, everything else as it came. */
const forPglite = (value: Schema.Json, type: string) =>
  type === "json" || type === "jsonb" ? JSON.stringify(value) : value;

const base64OfHex = (hex: string) =>
  Buffer.from(hex.slice(2), "hex").toString("base64");
// PGlite's session is UTC: `2026-12-01 10:00:00+00` as the worker's RFC 3339.
const rfc3339 = (text: string) =>
  new Date(`${text.replace(" ", "T").replace(/\+00$/u, "")}Z`).toISOString();
const asText = (text: string) => text;

/** Cells as the worker writes them, by type id: none is left a Date or bytes. */
const PARSERS = {
  17: base64OfHex,
  20: asText,
  1082: asText,
  1114: rfc3339,
  1184: rfc3339,
  1700: asText,
};

const CONTROL = /^\s*(?:begin|commit|end|rollback|savepoint|release)\b/iu;
const INSERT = /^\s*insert\b/iu;

const LEVELS = new Map([
  ["read_committed", "READ COMMITTED"],
  ["repeatable_read", "REPEATABLE READ"],
  ["serializable", "SERIALIZABLE"],
]);

const sortedKeys = (row: Row): Row =>
  Object.fromEntries(
    Object.entries(row).toSorted(([a], [b]) => a.localeCompare(b))
  );

/**
 * The worker's functions over a fresh PostgreSQL. `bound` keeps every parameter that reached it;
 * `pg` is the database itself, for a test to look at; `conflictCommits(n)` makes the next `n`
 * commits fail as a serialization failure (SQLSTATE 40001), as PostgreSQL ends a SERIALIZABLE
 * transaction that lost to another; `close` ends it.
 */
export const postgresInMemory = () => {
  const database = fresh();
  const bound: Bound[] = [];
  const calls: string[] = [];
  const open = new Set<string>();
  // The one session: a transaction holds it from its begin to its end.
  const session = Semaphore.makeUnsafe(1);
  let conflicts = 0;
  let names: Map<number, string> | undefined;

  const db = pg(async () => await database);

  const typeNames = Effect.gen(function* naming() {
    if (names !== undefined) {
      return names;
    }
    const conn = yield* db;
    const read = yield* pg(
      async () =>
        await conn.query<{ name: string; oid: number }>(
          "SELECT oid::int4 AS oid, typname AS name FROM pg_type"
        )
    );
    names = new Map(read.rows.map((row) => [row.oid, row.name]));
    return names;
  });

  /** Runs one statement as the worker would bind it; the rows as the worker answers them. */
  const run = (sql: string, given: readonly unknown[]) =>
    Effect.gen(function* running() {
      const conn = yield* db;
      const types = yield* typeNames;
      const described = yield* pg(async () => await conn.describeQuery(sql));
      const asked = described.queryParams.map(
        ({ dataTypeID }) => types.get(dataTypeID) ?? String(dataTypeID)
      );
      for (const [index, value] of given.entries()) {
        bound.push({ sql, type: asked[index] ?? "unknown", value });
      }
      const params = yield* Option.match(decodeParams(given), {
        onNone: () =>
          Effect.fail<WorkerError>({
            code: "INVALID_PARAM",
            message: "a parameter is not JSON",
          }),
        onSome: Effect.succeed,
      });
      const values: unknown[] = [];
      for (const [index, value] of params.entries()) {
        const type = asked[index] ?? "unknown";
        if (!fits(value, type)) {
          return yield* Effect.fail<WorkerError>({
            code: "DRIVER_ERROR",
            inner_code: "22P03",
            message: `incorrect binary data format in bind parameter ${index + 1}: a JSON ${kindOf(value)} cannot be bound as ${type}`,
          });
        }
        values.push(value === null ? null : forPglite(value, type));
      }
      const result = yield* pg(
        async () => await conn.query(sql, values, { parsers: PARSERS })
      );
      const columns = result.fields.map(({ dataTypeID, name }) => ({
        name,
        type: types.get(dataTypeID) ?? "",
      }));
      const rows: readonly Row[] = decodeRows(result.rows);
      return { affected: result.affectedRows ?? 0, columns, rows };
    });

  const read = (sql: string, params: readonly unknown[], max?: number) =>
    Effect.gen(function* reading() {
      const conn = yield* db;
      yield* pg(async () => await conn.exec("BEGIN READ ONLY"));
      const { columns, rows } = yield* run(sql, params).pipe(
        Effect.tapError(() => pg(async () => await conn.exec("ROLLBACK")))
      );
      yield* pg(async () => await conn.exec("COMMIT"));
      const kept = max === undefined ? rows : rows.slice(0, max);
      return {
        columns,
        row_count: kept.length,
        rows: kept,
        truncated: kept.length < rows.length,
      };
    });

  const write = (sql: string, params: readonly unknown[]) =>
    Effect.map(run(sql, params), ({ affected, columns, rows }) => {
      if (columns.length === 0) {
        return {
          affected_rows: affected,
          last_insert_id: null,
          returned_rows: [],
        };
      }
      const first = rows[0]?.[columns[0]?.name ?? ""];
      const id = isText(first) || isInt(first) ? String(first) : null;
      return {
        affected_rows: rows.length,
        last_insert_id: INSERT.test(sql) ? id : null,
        returned_rows: rows.map(sortedKeys),
      };
    });

  /** A plain statement waits while a transaction holds the session. */
  const alone = Semaphore.withPermits(session, 1);

  const pinned = (id: string) =>
    open.has(id)
      ? Effect.void
      : Effect.fail<WorkerError>({
          code: "TRANSACTION_NOT_FOUND",
          message: `no open transaction ${id}`,
        });

  const finish = (commit: boolean) =>
    Effect.gen(function* finishing() {
      const conn = yield* db;
      if (commit && conflicts > 0) {
        conflicts -= 1;
        yield* pg(async () => await conn.exec("ROLLBACK"));
        return yield* Effect.fail<WorkerError>({
          code: "DRIVER_ERROR",
          inner_code: "40001",
          message:
            "could not serialize access due to read/write dependencies among transactions",
        });
      }
      yield* pg(async () => await conn.exec(commit ? "COMMIT" : "ROLLBACK"));
    });

  /** Ends a transaction, as the worker does even when its commit fails: the session is free again. */
  const end = (id: string, commit: boolean) =>
    Effect.gen(function* ending() {
      yield* pinned(id);
      open.delete(id);
      yield* finish(commit).pipe(
        Effect.ensuring(Semaphore.release(session, 1))
      );
    });

  const begin = (isolation: string | undefined) =>
    Effect.gen(function* beginning() {
      yield* Semaphore.take(session, 1);
      const conn = yield* db;
      const level = LEVELS.get(isolation ?? "");
      yield* pg(
        async () =>
          await conn.exec(
            level === undefined ? "BEGIN" : `BEGIN ISOLATION LEVEL ${level}`
          )
      ).pipe(Effect.tapError(() => Semaphore.release(session, 1)));
      const id = randomUUID();
      open.add(id);
      return {
        transaction: {
          expires_at: new Date(Date.now() + 30_000).toISOString(),
          id,
        },
      };
    });

  const answer = <A>(id: string, work: Effect.Effect<A, WorkerError>) =>
    Effect.andThen(
      Effect.sync(() => calls.push(id)),
      work.pipe(Effect.catch(refuse))
    );

  const layer = serve(
    implement(Database.query, (input) =>
      answer(
        "database::query",
        alone(read(input.sql, input.params, input.max_rows))
      )
    ),
    implement(Database.execute, (input) =>
      answer("database::execute", alone(write(input.sql, input.params)))
    ),
    implement(Database.beginTransaction, (input) =>
      answer("database::beginTransaction", begin(input.isolation))
    ),
    implement(Database.transactionQuery, (input) =>
      answer(
        "database::transactionQuery",
        Effect.andThen(
          pinned(input.transaction_id),
          Effect.map(run(input.sql, input.params), ({ columns, rows }) => ({
            columns,
            row_count: rows.length,
            rows,
            truncated: false,
          }))
        )
      )
    ),
    implement(Database.transactionExecute, (input) =>
      answer(
        "database::transactionExecute",
        CONTROL.test(input.sql)
          ? Effect.fail<WorkerError>({
              code: "INVALID_PARAM",
              message: "transaction-control SQL is not allowed",
            })
          : Effect.andThen(
              pinned(input.transaction_id),
              write(input.sql, input.params)
            )
      )
    ),
    implement(Database.commitTransaction, (input) =>
      answer(
        "database::commitTransaction",
        Effect.as(end(input.transaction_id, true), { committed: true })
      )
    ),
    implement(Database.rollbackTransaction, (input) =>
      answer(
        "database::rollbackTransaction",
        Effect.as(end(input.transaction_id, false), { rolled_back: true })
      )
    )
  );

  return {
    bound,
    calls,
    close: async () => {
      const conn = await database;
      await conn.close();
    },
    conflictCommits: (count: number) => {
      conflicts = count;
    },
    layer,
    pg: database,
  };
};
