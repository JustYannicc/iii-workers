// Disposable PostgreSQL only. This closes one of this client's own sessions.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { privateSql, privateTransaction } from "../src/private-sql.ts";
import { databaseLayer, pg } from "./scratch-pg.ts";

const verify = Effect.gen(function* verify() {
  const sql = yield* SqlClient.SqlClient;
  const key = randomUUID();
  const create = sql`CREATE TEMP TABLE sample (
    id text UNIQUE DEFERRABLE INITIALLY DEFERRED
  ) ON COMMIT DROP`;
  const duplicate = sql`INSERT INTO sample VALUES (${key}),(${key})`;
  // Body succeeds. The server refuses the commit.
  const failed = yield* Effect.flip(
    privateTransaction(Effect.andThen(create, duplicate))
  );
  assert.equal(failed.reason, "invalid");
  assert.equal(failed.outcome, "uncertain");
  assert.ok(!inspect(failed, { depth: 20 }).includes(key));

  const conflict = yield* Effect.flip(
    privateTransaction(
      sql`DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '40001'; END $$`
    )
  );
  assert.equal(conflict.reason, "conflict");
  assert.equal(conflict.outcome, "rolled_back");

  // A lost connection while running the body also prevents cleanup.
  const disconnected = yield* Effect.flip(
    privateTransaction(sql`SELECT pg_terminate_backend(pg_backend_pid())`)
  );
  assert.equal(disconnected.outcome, "uncertain");
  assert.ok(
    !inspect(disconnected, { depth: 20 }).includes("pg_terminate_backend")
  );
  assert.deepEqual(yield* sql`SELECT 1 AS fresh`, [{ fresh: 1 }]);
});

await Effect.runPromise(privateSql(Effect.provide(verify, pg)));

const missing = randomUUID();
const acquisition = await Effect.runPromise(
  Effect.flip(
    privateSql(
      Effect.gen(function* open() {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`SELECT 1`;
      }).pipe(Effect.provide(databaseLayer(missing)))
    )
  )
);
assert.equal(acquisition.outcome, "uncertain");
assert.ok(!inspect(acquisition, { depth: 20 }).includes(missing));
