import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Exit } from "effect";
import { SqlClient } from "effect/sql";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { test } from "vitest";

import { postgresWire } from "./team-postgres.ts";

test.each(["COMMIT", "ROLLBACK"])(
  "a missing %s reply closes the checked session without repeating the write",
  async (command) => {
    const db = await PGlite.create();
    try {
      await db.exec("CREATE TABLE receipts (n int)");
      let held = 0;
      let confirmed = 0;
      let opened = 0;
      const wire = postgresWire(db, {
        withhold: (response) => {
          if (!response.includes(`${command}\0`)) {
            return false;
          }
          held += 1;
          return true;
        },
      });
      const session = managedSession(PgClient, 500, {
        ssl: false,
        stream: () => {
          opened += 1;
          return wire;
        },
      });
      const run = Effect.gen(function* write() {
        const sql = yield* SqlClient.SqlClient;
        const out = yield* Effect.exit(
          sql.withTransaction(
            Effect.gen(function* insert() {
              yield* sql.withTransaction(sql`INSERT INTO receipts VALUES (1)`);
              yield* sql.afterCommit(
                Effect.sync(() => {
                  confirmed += 1;
                })
              );
              if (command === "ROLLBACK") {
                return yield* Effect.fail("refused");
              }
            })
          )
        );
        assert.ok(Exit.isFailure(out));
        assert.equal(held, 1);
        assert.equal(confirmed, 0);
        assert.equal(yield* Effect.isFailure(sql`SELECT 1`), true);
        assert.equal(opened, 1);
      });
      await Effect.runPromise(Effect.provide(run, session));
      assert.ok(wire.destroyed);
      const read = managedSession(PgClient, 500, {
        ssl: false,
        stream: () => postgresWire(db, {}),
      });
      const rows = await Effect.runPromise(
        SqlClient.SqlClient.use((sql) => sql`SELECT n FROM receipts`).pipe(
          Effect.provide(read)
        )
      );
      assert.deepEqual(rows, command === "COMMIT" ? [{ n: 1 }] : []);
    } finally {
      await db.close();
    }
  }
);
