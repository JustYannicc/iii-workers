// `@effect/sql-sqlite-node` used directly inside a worker: Effect's own SQLite client on a file the
// worker owns, served as a function, and where it differs from the `database` worker's client.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { SqliteClient } from "@effect/sql-sqlite-node";
import { Cause, Effect, Exit, Layer, Schema, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { call, defineFunction, implement, serve } from "iii-effect";

import * as Sql from "../src/sql-client.ts";
import { databaseInMemory } from "./support/database.ts";
import { testWorker } from "./support/test-worker.ts";

const folder = mkdtempSync(path.join(tmpdir(), "map-sql-sqlite-node-"));
process.once("exit", () => {
  rmSync(folder, { force: true, recursive: true });
});

const tally = defineFunction({
  description: "Adds one to a named counter and returns its new value.",
  id: "effx-sql::tally",
  input: Schema.Struct({ name: Schema.String }),
  output: Schema.Struct({ value: Schema.Int }),
});

const tallyLive = implement(tally, ({ name }) =>
  Effect.gen(function* tallyHandler() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{
      value: number;
    }>`INSERT INTO counters (name, value) VALUES (${name}, 1) ON CONFLICT (name) DO UPDATE SET value = value + 1 RETURNING value`;
    return { value: row?.value ?? 0 };
  }).pipe(Effect.orDie)
);

await test("a served function keeps its data in a SQLite file through SqliteClient", async () => {
  const filename = path.join(folder, "tally.db");
  // The client is built once with the worker, as a layer, and shared by every invocation.
  const client = SqliteClient.layer({ filename });
  const migrate = Layer.effectDiscard(
    Effect.flatMap(
      Effect.service(SqlClient.SqlClient),
      (sql) =>
        sql`CREATE TABLE IF NOT EXISTS counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL)`
    )
  );
  const worker = serve(tallyLive).pipe(
    Layer.provide(migrate),
    Layer.provideMerge(client),
    Layer.provideMerge(testWorker())
  );
  const values = await Effect.runPromise(
    Effect.all(
      [
        call(tally, { name: "a" }),
        call(tally, { name: "a" }),
        call(tally, { name: "b" }),
      ],
      { concurrency: "unbounded" }
    ).pipe(Effect.provide(worker))
  );
  assert.deepEqual(
    values.map(({ value }) => value).toSorted((a, b) => a - b),
    [1, 1, 2]
  );
  const file = new DatabaseSync(filename);
  const rows = file
    .prepare("SELECT name, value FROM counters ORDER BY name")
    .all()
    .map((row) => ({ ...row }));
  file.close();
  assert.deepEqual(rows, [
    { name: "a", value: 2 },
    { name: "b", value: 1 },
  ]);
});

// An inner level fails and the outer level catches it: what is left committed.
const partial = Effect.gen(function* partial() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE t (n INTEGER)`;
  const outcome = yield* Effect.exit(
    sql.withTransaction(
      Effect.andThen(
        sql`INSERT INTO t (n) VALUES (1)`,
        Effect.ignore(
          sql.withTransaction(
            Effect.andThen(
              sql`INSERT INTO t (n) VALUES (2)`,
              Effect.fail("inner")
            )
          )
        )
      )
    )
  );
  const rows = yield* sql<{ n: number }>`SELECT n FROM t ORDER BY n`;
  return { committed: Exit.isSuccess(outcome), rows: rows.map(({ n }) => n) };
});

await test('savepoints: SqliteClient rolls back only the failed inner level, nested: "join" rolls back everything', async () => {
  const direct = await Effect.runPromise(
    partial.pipe(
      Effect.provide(
        SqliteClient.layer({ filename: path.join(folder, "savepoint.db") })
      )
    )
  );
  assert.deepEqual(direct, { committed: true, rows: [1] });
  const database = databaseInMemory();
  const joined = await Effect.runPromise(
    partial.pipe(
      Effect.provide(
        Layer.merge(Sql.layer({ nested: "join" }), database.layer).pipe(
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(joined, { committed: false, rows: [] });
});

await test("statement.stream dies in SqliteClient 4.2.1: it has no cursor either", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* streamed() {
      const sql = yield* SqlClient.SqlClient;
      return yield* Stream.runCollect(sql`SELECT 1 AS n`.stream);
    }).pipe(
      Effect.provide(
        SqliteClient.layer({ filename: path.join(folder, "stream.db") })
      )
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(Cause.pretty(exit.cause), /executeStream not implemented/u);
});
