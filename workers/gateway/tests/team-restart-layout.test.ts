import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { acquire, createLeaseTable } from "iii-effect-adapters/generation";
import { initialize } from "ledger/ingest";
import { test } from "vitest";

import { openOutbox } from "../src/team/outbox.ts";
import {
  initializeUsageStorage,
  UsageStorageMismatch,
} from "../src/team/usage-storage.ts";
import { postgres } from "./team-postgres.ts";

test("matching columns alone cannot establish the restart layout", async () => {
  await Effect.runPromise(
    Effect.gen(function* checkLayout() {
      const sql = yield* SqlClient.SqlClient;
      yield* createLeaseTable;
      yield* initialize;
      yield* initializeUsageStorage;
      const token = yield* acquire("example", randomUUID(), 60_000);
      const refuses = (name: string) =>
        Effect.gen(function* refuseClaim() {
          const failure = yield* Effect.flip(openOutbox(token));
          assert.ok(failure instanceof UsageStorageMismatch);
          assert.equal(failure.table, name);
          assert.deepEqual(
            yield* sql`SELECT 1 FROM gateway_usage_progress`,
            []
          );
        });
      yield* sql`ALTER TABLE ledger_usage_losses DROP CONSTRAINT ledger_usage_losses_pkey,
      ADD PRIMARY KEY (generation,opening)`;
      yield* refuses("ledger_usage_losses");
      yield* sql`ALTER TABLE ledger_usage_losses DROP CONSTRAINT ledger_usage_losses_pkey,
      ADD PRIMARY KEY (bucket)`;
      // NOT VALID still checks new inserts. An extra rule must not be
      // invisible until the first takeover tries to reserve a slot.
      yield* sql`ALTER TABLE ledger_usage_losses ADD CONSTRAINT unexpected CHECK (bucket=0) NOT VALID`;
      yield* refuses("ledger_usage_losses");
      yield* sql`ALTER TABLE ledger_usage_losses DROP CONSTRAINT unexpected`;
      const constraints = yield* sql<{
        name: string;
        table: string;
        definition: string;
      }>`SELECT
      conname AS name, conrelid::regclass::text AS "table", pg_get_constraintdef(oid) AS definition
      FROM pg_constraint WHERE conrelid IN ('ledger_usage_losses'::regclass,
        'gateway_usage_ranges'::regclass, 'gateway_usage_progress'::regclass,
        'gateway_usage_admissions'::regclass) AND contype IN ('f','x','c')`;
      assert.ok(constraints.length > 10);
      for (const row of constraints) {
        yield* sql`ALTER TABLE ${sql(row.table)} DROP CONSTRAINT ${sql(row.name)}`;
        yield* refuses(row.table);
        yield* sql.unsafe(`ALTER TABLE ${row.table} ADD ${row.definition}`);
      }
      assert.equal((yield* openOutbox(token)).restartTracking, true);
    }).pipe(Effect.provide(postgres))
  );
});
