// Run against an isolated engine with a scratch PostgreSQL connection.
// A temporary table lives only on the transaction's connection.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { layer as worker } from "iii-effect";

import { layer } from "../src/sql-client.ts";

const pg = layer({ connection: "shop", dialect: "postgres" }).pipe(
  Layer.provideMerge(
    worker({
      name: "postgres-check",
      description: "Check PostgreSQL parameter and result types.",
      version: "0.0.0",
      telemetry: false,
    })
  )
);

const check = Effect.gen(function* matrix() {
  const sql = yield* SqlClient.SqlClient;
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
