import { Data, Effect } from "effect";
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

// PostgreSQL 18's pg_get_constraintdef output. Compare definitions rather
// than generated names, which can change on the empty-table upgrade.
const generationCheck =
  "CHECK (generation >= 1 AND generation <= '9007199254740991'::bigint)";
const firstCheck =
  "CHECK (first_bucket >= 0 AND (first_bucket % 900000::bigint) = 0)";
const bucketCheck = "CHECK (bucket >= 0 AND (bucket % 900000::bigint) = 0)";
const layouts = [
  [
    "gateway_usage_progress",
    "singleton:bool generation:int8 first_bucket:int8 next_bucket:int8",
    [
      "PRIMARY KEY (singleton)",
      "CHECK (singleton)",
      generationCheck,
      firstCheck,
      "CHECK (next_bucket >= first_bucket AND (next_bucket % 900000::bigint) = 0)",
    ],
  ],
  [
    "gateway_usage_ranges",
    "generation:int8 first_bucket:int8 through_bucket:int8 finalized_at:int8? opening:bool",
    [
      "PRIMARY KEY (generation, opening)",
      generationCheck,
      firstCheck,
      "CHECK (through_bucket >= first_bucket AND (through_bucket % 900000::bigint) = 0)",
      "CHECK (finalized_at >= (through_bucket + 900000) AND finalized_at <= (first_bucket + '2592000000'::bigint))",
      "CHECK (NOT opening OR first_bucket = through_bucket)",
      "EXCLUDE USING gist (int8range(first_bucket, through_bucket, '[]'::text) WITH &&)",
    ],
  ],
  [
    "gateway_usage_admissions",
    "delivery:uuid bucket:int8",
    ["PRIMARY KEY (delivery)", bucketCheck],
  ],
  [
    "ledger_usage_losses",
    "bucket:int8 generation:int8 opening:bool",
    [
      "PRIMARY KEY (bucket)",
      bucketCheck,
      "FOREIGN KEY (generation, opening) REFERENCES gateway_usage_ranges(generation, opening)",
    ],
  ],
] as const;

export class UsageStorageMismatch extends Data.TaggedError(
  "UsageStorageMismatch"
)<{
  readonly table: (typeof layouts)[number][0];
}> {}

// The provisioning transaction owns all DDL. An old standalone database
// without the group keeps its strict writer for this entire generation.
export const trackingAvailable = Effect.gen(function* checkTracking() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SELECT pg_advisory_xact_lock(173045, -1)`;
  const state = yield* restartTables;
  if (state === "absent") {
    return false;
  }
  const rows = yield* sql<{
    name: string;
    layout: string;
    valid: boolean;
    rules: string[];
  }>`
    SELECT c.relname AS name,
      ARRAY(SELECT pg_catalog.pg_get_constraintdef(k.oid, true)
        FROM pg_catalog.pg_constraint k
        WHERE k.conrelid=c.oid AND k.contype IN ('p','c','u','x','f')) AS rules,
      c.relkind='r' AND c.relpersistence='p' AND NOT c.relrowsecurity
      AND pg_catalog.pg_table_is_visible(c.oid)
      AND c.relnamespace=(SELECT relnamespace FROM pg_catalog.pg_class WHERE oid='ledger_intervals'::regclass)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid=c.oid
        AND ((c.relname='gateway_usage_progress' AND a.attname IN ('generation','next_bucket'))
          OR (c.relname='gateway_usage_ranges' AND a.attname='finalized_at'))
        AND NOT has_column_privilege(c.oid, a.attnum, 'UPDATE'))
      AND has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT') AS valid,
      (SELECT string_agg(a.attname || ':' || t.typname ||
        CASE WHEN a.attnotnull THEN '' ELSE '?' END, ' ' ORDER BY a.attnum)
        FROM pg_catalog.pg_attribute a JOIN pg_catalog.pg_type t ON t.oid=a.atttypid
        WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS layout
    FROM pg_catalog.pg_class c WHERE c.relname IN ${sql.in(layouts.map(([name]) => name))}
      AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)`;
  for (const [table, layout, rules] of layouts) {
    const matches = rows.filter((row) => row.name === table);
    const [match] = matches;
    if (
      matches.length !== 1 ||
      match?.valid !== true ||
      match.layout !== layout ||
      match.rules.length !== rules.length ||
      !rules.every((rule) => match.rules.includes(rule))
    ) {
      return yield* new UsageStorageMismatch({ table });
    }
  }
  if (state !== "ready") {
    return yield* new InvalidAttempt();
  }
  return true;
});
