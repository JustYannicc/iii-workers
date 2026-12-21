// Hold setup's transaction open until another backend is actually waiting
// for it. Without coordination even IF NOT EXISTS can lose at commit.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { createLeaseTable } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { openOutbox } from "../src/team/outbox.ts";
import type { SqlRuntime } from "./acceptance/managed/pg.ts";

export const provisionUsage = async (
  setup: SqlRuntime,
  worker: SqlRuntime,
  token: Generation,
  table: boolean
) => {
  const opening = await setup.runPromise(
    Effect.gen(function* provision() {
      const sql = yield* SqlClient.SqlClient;
      yield* table
        ? sql`DROP TABLE gateway_outbox`
        : sql`DROP INDEX gateway_pending`;
      yield* sql`DELETE FROM gateway_usage_writer`;
      return yield* sql.withTransaction(
        Effect.gen(function* createIndex() {
          yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(173047, 1)`;
          yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ledger_rates'))`;
          if (table) {
            yield* sql`CREATE TABLE gateway_outbox (
              delivery uuid PRIMARY KEY, bucket bigint NOT NULL, turn jsonb NOT NULL,
              ready boolean NOT NULL DEFAULT false)`;
          }
          yield* sql`CREATE INDEX gateway_pending ON gateway_outbox(bucket,ready)`;
          const pending = Promise.allSettled([
            worker.runPromise(openOutbox(token)),
          ]);
          const locks = sql<{ kind: string }>`SELECT locktype AS kind
            FROM pg_catalog.pg_locks WHERE NOT granted
              AND pg_backend_pid() = ANY(pg_catalog.pg_blocking_pids(pid))`;
          const [lock] = yield* locks.pipe(
            Effect.repeat({ until: (rows) => rows.length > 0 }),
            Effect.timeout("5 seconds")
          );
          return { pending, lock };
        })
      );
    })
  );
  const [result] = await opening.pending;
  assert.equal(result.status, "fulfilled");
  assert.equal(opening.lock?.kind, "advisory");
};

// public.pool_leases exists. The stored schema name must not be folded to
// lowercase, and an already complete schema must take no creation lock.
export const checkNamespace = async (client: SqlRuntime) => {
  await client.runPromise(
    Effect.gen(function* checkCreationLock() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE SCHEMA "Public"`;
      const held = sql.withTransaction(
        Effect.gen(function* initialize() {
          yield* sql`SET LOCAL search_path TO "Public"`;
          yield* createLeaseTable;
          const rows = yield* sql`SELECT 1 FROM pg_catalog.pg_locks WHERE
            pid = pg_backend_pid() AND locktype = 'advisory' AND granted`;
          return rows.length;
        })
      );
      assert.equal(yield* held, 1);
      assert.equal(yield* held, 0);
    })
  );
};
