import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";
import { restartTables } from "ledger/ingest";

import { InvalidAttempt } from "./usage-turn.ts";

// Only the empty, pre-writer layout can be upgraded. Keep the table OIDs
// and existing grants. All DDL shares the provisioning transaction.
const upgrade = Effect.gen(function* upgradeUsageStorage() {
  const sql = yield* SqlClient.SqlClient;
  const [keys] = yield* sql<{
    columns: number;
  }>`SELECT count(*)::int AS columns
    FROM pg_catalog.pg_attribute
    WHERE attrelid IN ('gateway_usage_ranges'::regclass, 'ledger_usage_losses'::regclass)
      AND attname='opening' AND attnotnull AND atttypid='boolean'::regtype AND NOT attisdropped`;
  if (keys?.columns === 2) {
    return;
  }
  if (keys?.columns !== 0) {
    return yield* new InvalidAttempt();
  }
  yield* sql`LOCK TABLE gateway_usage_progress, gateway_usage_admissions,
    gateway_usage_ranges, ledger_usage_losses IN ACCESS EXCLUSIVE MODE`;
  const existing = yield* sql`SELECT 1 FROM gateway_usage_progress
    UNION ALL SELECT 1 FROM gateway_usage_admissions
    UNION ALL SELECT 1 FROM gateway_usage_ranges
    UNION ALL SELECT 1 FROM ledger_usage_losses LIMIT 1`;
  if (existing.length > 0) {
    return yield* new InvalidAttempt();
  }
  yield* sql`ALTER TABLE ledger_usage_losses
    DROP CONSTRAINT ledger_usage_losses_generation_fkey,
    ADD COLUMN opening boolean NOT NULL DEFAULT false`;
  yield* sql`ALTER TABLE gateway_usage_ranges
    DROP CONSTRAINT gateway_usage_ranges_pkey,
    ADD COLUMN opening boolean NOT NULL DEFAULT false,
    ADD PRIMARY KEY (generation, opening),
    ADD CHECK (NOT opening OR first_bucket = through_bucket)`;
  yield* sql`ALTER TABLE ledger_usage_losses ADD FOREIGN KEY (generation, opening)
    REFERENCES gateway_usage_ranges(generation, opening)`;
});

// Provision once after Ledger, in the pool's trusted schema. A provisioned
// writer needs SELECT on all four, INSERT on all four, UPDATE on progress
// and UPDATE(finalized_at) on ranges. No writer needs DELETE.
const provision = Effect.gen(function* createUsageStorage() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SELECT pg_advisory_xact_lock(173045, -1)`;
  const state = yield* restartTables;
  if (state === "ready") {
    return yield* upgrade;
  }
  if (state !== "absent") {
    return yield* new InvalidAttempt();
  }
  yield* sql`CREATE TABLE gateway_usage_progress (
    singleton boolean PRIMARY KEY CHECK (singleton),
    generation bigint NOT NULL CHECK (generation BETWEEN 1 AND 9007199254740991),
    first_bucket bigint NOT NULL CHECK (first_bucket >= 0 AND first_bucket % 900000 = 0),
    next_bucket bigint NOT NULL CHECK (next_bucket >= first_bucket AND next_bucket % 900000 = 0))`;
  // One completion time covers the entire inclusive range. A sweep may
  // trim loss rows, but never changes the original receipt deadline.
  yield* sql`CREATE TABLE gateway_usage_ranges (
    generation bigint NOT NULL CHECK (generation BETWEEN 1 AND 9007199254740991),
    first_bucket bigint NOT NULL CHECK (first_bucket >= 0 AND first_bucket % 900000 = 0),
    through_bucket bigint NOT NULL CHECK (through_bucket >= first_bucket AND through_bucket % 900000 = 0),
    finalized_at bigint CHECK (finalized_at BETWEEN through_bucket + 900000 AND first_bucket + 2592000000),
    opening boolean NOT NULL DEFAULT false CHECK (NOT opening OR first_bucket = through_bucket),
    PRIMARY KEY (generation, opening),
    EXCLUDE USING gist (int8range(first_bucket, through_bucket, '[]') WITH &&))`;
  yield* sql`CREATE TABLE ledger_usage_losses (
    bucket bigint PRIMARY KEY CHECK (bucket >= 0 AND bucket % 900000 = 0),
    generation bigint NOT NULL,
    opening boolean NOT NULL DEFAULT false,
    FOREIGN KEY (generation, opening) REFERENCES gateway_usage_ranges(generation, opening))`;
  yield* sql`CREATE INDEX ledger_usage_loss_generation ON ledger_usage_losses(generation)`;
  yield* sql`CREATE TABLE gateway_usage_admissions (
    delivery uuid PRIMARY KEY,
    bucket bigint NOT NULL CHECK (bucket >= 0 AND bucket % 900000 = 0))`;
  yield* sql`CREATE INDEX gateway_usage_admission_bucket ON gateway_usage_admissions(bucket)`;
  yield* sql`REVOKE ALL ON gateway_usage_progress, gateway_usage_ranges,
    ledger_usage_losses, gateway_usage_admissions FROM PUBLIC`;
  if ((yield* restartTables) !== "ready") {
    return yield* new InvalidAttempt();
  }
});

// The writer claims its generation separately. Provisioning creates no
// coverage and never fills in rows missing from an existing store.
export const initializeUsageStorage = SqlClient.SqlClient.use((sql) =>
  sql.withTransaction(provision)
).pipe(privateSql);
