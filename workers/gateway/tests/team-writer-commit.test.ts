import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";

import { PgClient } from "@effect/sql-pg";
import { PGlite } from "@electric-sql/pglite";
import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";
import { test } from "vitest";

import { transaction } from "../src/routing/transaction.ts";
import { postgresWire } from "./team-postgres.ts";

test("a silent writer COMMIT stays uncertain even if the server committed", async () => {
  const db = await PGlite.create();
  let commits = 0;
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket
      .pipe(
        postgresWire(db, {
          withhold: (reply) => {
            if (reply.includes("COMMIT\0")) {
              commits += 1;
              return true;
            }
            return false;
          },
        })
      )
      .pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await db.exec("CREATE TABLE changes (n integer)");
    const { port } = Schema.decodeUnknownSync(
      Schema.Struct({ port: Schema.Int })
    )(server.address());
    const url = Redacted.make(`postgres://writer@127.0.0.1:${port}/postgres`);
    let pending = false;
    let confirmed = false;
    const write = SqlClient.SqlClient.use((sql) =>
      transaction(
        { pool: "example", generation: 1, check: Effect.void },
        sql`INSERT INTO changes VALUES (1)`.pipe(Effect.as(1)),
        {
          pending: (value) => {
            pending = value !== undefined;
          },
          committed: () => {
            confirmed = true;
          },
        }
      )
    );
    assert.equal(
      await Effect.runPromise(
        Effect.isFailure(write).pipe(
          Effect.provide(PgClient.layer(postgresTransport(url, 500)))
        )
      ),
      true
    );
    assert.ok(pending);
    assert.ok(!confirmed);
    assert.equal(commits, 1);
    assert.equal(connections, 1);
    const { rows } = await db.query("SELECT n FROM changes");
    assert.deepEqual(rows, [{ n: 1 }]);
  } finally {
    server.close();
    await db.close();
  }
});
