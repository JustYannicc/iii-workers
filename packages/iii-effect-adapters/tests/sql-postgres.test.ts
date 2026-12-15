import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { CallFailed, implement, serve } from "iii-effect";
import { test } from "vitest";

import * as Database from "../src/database.ts";
import * as Sql from "../src/sql-client.ts";
import { databaseInMemory } from "./support/database.ts";
import { testWorker } from "./support/test-worker.ts";

const postgres = Sql.layer({ connection: "shop", dialect: "postgres" });

test("PostgreSQL uses the named pool, numbered parameters and exact result types", async () => {
  const reads = serve(
    implement(Database.query, (input) =>
      Effect.sync(() => {
        assert.deepEqual(input, {
          db: "shop",
          params: [true, "1152921504606846976", "AQI="],
          sql: 'SELECT * FROM "app"."some""table" WHERE active = $1::boolean AND id = $2::text::bigint AND data = decode($3::text, \'base64\')',
        });
        return {
          columns: [
            { name: "id", type: "int8" },
            { name: "data", type: "bytea" },
          ],
          row_count: 1,
          rows: [{ data: "AQI=", id: "1152921504606846976" }],
          truncated: false,
        };
      })
    )
  );
  const live = Layer.merge(postgres, reads).pipe(
    Layer.provideMerge(testWorker())
  );
  const rows = await Effect.runPromise(
    Effect.gen(function* read() {
      const sql = yield* SqlClient.SqlClient;
      assert.equal(
        sql.onDialectOrElse({ orElse: () => false, pg: () => true }),
        true
      );
      assert.deepEqual(
        sql`INSERT INTO t ${sql.insert([{ id: 1 }, { id: 2 }])} RETURNING id`.compile(),
        [
          'INSERT INTO t ("id") VALUES ($1::int8),($2::int8) RETURNING id',
          [1, 2],
        ]
      );
      assert.deepEqual(
        sql`FROM ${sql.updateValues([{ id: 1 }, { id: 2 }], "source")}`.compile(),
        ['FROM (VALUES ($1::int8),($2::int8)) AS "source"("id")', [1, 2]]
      );
      return yield* sql`SELECT * FROM ${sql('app.some"table')} WHERE active = ${true} AND id = ${2n ** 60n} AND data = ${new Uint8Array([1, 2])}`;
    }).pipe(Effect.provide(live))
  );
  assert.deepEqual(rows, [
    { data: new Uint8Array([1, 2]), id: "1152921504606846976" },
  ]);
});

test("a caught failed PostgreSQL statement still rolls back the transaction", async () => {
  const database = databaseInMemory();
  const live = Layer.merge(postgres, database.layer).pipe(
    Layer.provideMerge(testWorker())
  );
  const error = await Effect.runPromise(
    Effect.gen(function* aborted() {
      const sql = yield* SqlClient.SqlClient;
      return yield* Effect.flip(
        sql.withTransaction(Effect.ignore(sql`SELECT * FROM missing_table`))
      );
    }).pipe(Effect.provide(live))
  );
  assert.match(error.message, /whole transaction rolled back/u);
  assert.deepEqual(
    database.calls.map(({ id }) => id),
    [
      "database::beginTransaction",
      "database::transactionQuery",
      "database::rollbackTransaction",
    ]
  );
});

test("postgres SQLSTATEs distinguish transaction conflicts from constraints", () => {
  for (const [state, tag, retryable] of [
    ["23505", "UniqueViolation", false],
    ["40001", "SerializationError", true],
    ["40P01", "DeadlockError", true],
    ["23503", "ConstraintError", false],
    ["42601", "SqlSyntaxError", false],
  ] as const) {
    const error = Database.toSqlError(
      new CallFailed({
        code: "HANDLER_ERROR",
        functionId: "database::transactionExecute",
        message: JSON.stringify({ code: "DRIVER_ERROR", inner_code: state }),
      })
    );
    assert.equal(error.reason._tag, tag);
    assert.equal(error.isRetryable, retryable);
  }
});

const poolFailure = (
  functionId: string,
  body: Record<string, string | number | null>
) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler error: ${JSON.stringify(body)}`,
  });

test("a PostgreSQL pool network failure is retryable before the statement starts", () => {
  const network = {
    code: "DRIVER_ERROR",
    driver: "postgres",
    inner_code: null,
    message: "pool connection failed (network)",
  };
  for (const id of [
    "database::query",
    "database::execute",
    "database::beginTransaction",
  ]) {
    for (const body of [network, { code: "POOL_TIMEOUT", waited_ms: 500 }]) {
      const cause = poolFailure(id, body);
      const error = Database.toSqlError(cause);
      assert.equal(error.reason._tag, "ConnectionError");
      assert.equal(error.isRetryable, true);
      assert.equal(error.reason.operation, id);
      assert.equal(error.reason.cause, cause);
    }
  }
  for (const body of [
    { ...network, driver: "sqlite" },
    { ...network, code: "INVALID_PARAM" },
    { ...network, inner_code: "P0001" },
    { ...network, message: "pool connection failed (auth)" },
    { ...network, message: "connection refused" },
    { ...network, message: `detail: ${network.message}` },
    { ...network, message: `${network.message} (more)` },
  ]) {
    const error = Database.toSqlError(poolFailure("database::execute", body));
    assert.equal(error.reason._tag, "UnknownError");
    assert.equal(error.isRetryable, false);
  }
  const transport = Database.toSqlError(
    new CallFailed({
      code: "TIMEOUT",
      functionId: "database::execute",
      message: JSON.stringify(network),
    })
  );
  assert.notEqual(transport.reason._tag, "ConnectionError");
  const commit = Database.toSqlError(
    poolFailure("database::commitTransaction", network)
  );
  assert.equal(commit.reason._tag, "UnknownError");
  assert.equal(commit.isRetryable, false);
});
