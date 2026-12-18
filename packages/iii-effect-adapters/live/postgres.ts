// Run against an isolated engine with a scratch PostgreSQL connection.
// The migration check creates two uniquely named tables and drops them on exit.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { Migrator, SqlClient, SqlError } from "effect/sql";
import { layer as worker } from "iii-effect";

import { layer } from "../src/sql-client.ts";

const pg = layer({ connection: "shop", dialect: "postgres" }).pipe(
  Layer.provideMerge(
    worker({
      name: "postgres-check",
      description:
        "Check PostgreSQL bindings, migrations, transactions and errors.",
      version: "0.0.0",
      telemetry: false,
    })
  )
);

const migrations = Effect.gen(function* migrations() {
  const sql = yield* SqlClient.SqlClient;
  const name = `adapter_${randomUUID().replaceAll("-", "")}`;
  const rows = sql(name);
  const table = `${name}_migrations`;
  const ledger = sql(table);
  yield* Effect.addFinalizer(() =>
    Effect.orDie(sql`DROP TABLE IF EXISTS ${rows}, ${ledger}`)
  );

  const create = sql`CREATE TABLE ${rows} (id integer PRIMARY KEY)`;
  const insert = sql`INSERT INTO ${rows} VALUES (1)`;
  const migrate = (
    second: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>
  ) =>
    Migrator.make({})({
      loader: Migrator.fromRecord({ "1_create": create, "2_insert": second }),
      table,
    });

  // Both the first migration's DDL and the second migration's write must be reversible.
  const failed = yield* Effect.flip(migrate(Effect.andThen(insert, insert)));
  assert.ok(failed._tag === "MigrationError");
  assert.equal(failed.kind, "Failed");
  assert.ok(SqlError.isSqlError(failed.cause));
  assert.equal(failed.cause.reason._tag, "UniqueViolation");
  assert.equal(
    failed.cause.reason._tag === "UniqueViolation" &&
      failed.cause.reason.constraint,
    "unknown"
  );
  assert.deepEqual(yield* sql`SELECT migration_id FROM ${ledger}`, []);
  assert.deepEqual(yield* migrate(insert), [
    [1, "create"],
    [2, "insert"],
  ]);
  assert.deepEqual(yield* migrate(insert), []);
  assert.deepEqual(yield* sql`SELECT id FROM ${rows}`, [{ id: 1 }]);
  assert.deepEqual(
    yield* sql`SELECT migration_id FROM ${ledger} ORDER BY migration_id`,
    [{ migration_id: 1 }, { migration_id: 2 }]
  );

  const syntax = yield* Effect.flip(sql`SELECT 1 +`);
  assert.equal(syntax.reason._tag, "SqlSyntaxError");
  const nested = yield* Effect.flip(
    sql.withTransaction(
      sql.withTransaction(Effect.die(new Error("nested body ran")))
    )
  );
  assert.equal(nested.reason.operation, "savepoint");
});

const check = Effect.gen(function* matrix() {
  const sql = yield* SqlClient.SqlClient;
  yield* Effect.scoped(migrations);
  const uuid = "00000000-0000-4000-8000-000000000001";
  const uuidError = yield* Effect.flip(
    sql.withTransaction(
      Effect.gen(function* typedStrings() {
        yield* sql`CREATE TEMP TABLE uuid_values (id uuid) ON COMMIT DROP`;
        yield* sql`INSERT INTO uuid_values VALUES (${uuid}::uuid)`;
        return yield* sql`INSERT INTO uuid_values ${sql.insert({ id: uuid })}`;
      })
    )
  );
  assert.match(uuidError.message, /type uuid.*type text/u);
  const instant = new Date("2020-01-02T03:04:05.123Z");
  const bytes = new Uint8Array([0, 1, 128, 255]);
  const document = { text: "café 🌱", values: [1, true, null] };
  yield* sql.withTransaction(
    Effect.gen(function* roundTrip() {
      assert.deepEqual(
        yield* sql`SELECT current_setting('transaction_isolation') AS level`,
        [{ level: "serializable" }]
      );
      yield* sql`CREATE TEMP TABLE documents (body jsonb, items jsonb) ON COMMIT DROP`;
      yield* sql`INSERT INTO documents ${sql.insert({ body: document, items: [1, 2, 3] })}`;
      assert.deepEqual(yield* sql`SELECT body, items FROM documents`, [
        { body: document, items: [1, 2, 3] },
      ]);
      yield* sql`CREATE TEMP TABLE adapter_types (
      id bigint PRIMARY KEY, epoch bigint, small smallint, regular integer, flag boolean,
      fraction real, precise double precision, amount numeric, cost numeric, label text, data bytea,
      instant timestamptz, local_time timestamp, missing text, doc jsonb, original json
    ) ON COMMIT DROP`;
      yield* sql`INSERT INTO adapter_types VALUES (
      ${2n ** 60n}, ${instant.getTime()}, ${-32_000}, ${12_345_678}, ${true},
      ${1.25}, ${-2.125}, ${"12345678901234567890.123"}::numeric, ${42},
      ${document.text}, ${bytes}, ${instant}, ${"2020-01-02 03:04:05.123"}::timestamp,
      ${null}, ${JSON.stringify(document)}::jsonb, ${JSON.stringify(document)}::json
    )`;
      const [row] = yield* sql`SELECT *, ${"12345678"}::bigint AS digits,
      ARRAY[${1}, ${2}]::int[] AS numbers FROM adapter_types`;
      assert.deepEqual(row, {
        amount: "12345678901234567890.123",
        cost: "42",
        data: bytes,
        digits: "12345678",
        doc: document,
        epoch: String(instant.getTime()),
        flag: true,
        fraction: 1.25,
        id: "1152921504606846976",
        instant: instant.toISOString(),
        label: document.text,
        local_time: instant.toISOString(),
        missing: null,
        numbers: [1, 2],
        original: document,
        precise: -2.125,
        regular: 12_345_678,
        small: -32_000,
      });
    })
  );
});
await Effect.runPromise(check.pipe(Effect.provide(pg)));
