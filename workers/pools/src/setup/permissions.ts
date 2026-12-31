import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { installSamplingMode } from "./sampling-mode.ts";

const inspectWriterClaim = Effect.gen(function* inspectClaim() {
  const sql = yield* SqlClient.SqlClient;
  const [claim] = yield* sql<{
    owner: string;
    ownerIsSetup: boolean;
    caller: string;
    ledgerCanReadGeneration: boolean;
    ledgerHasExcessAccess: boolean;
  }>`SELECT table_owner.rolname AS owner,
    c.relowner = current_user::regrole AS "ownerIsSetup",
    current_user AS caller,
    has_column_privilege('pool_ledger', c.oid, generation.attnum, 'SELECT')
      AS "ledgerCanReadGeneration",
    (has_table_privilege('pool_ledger', c.oid,
      'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR has_any_column_privilege('pool_ledger', c.oid, 'INSERT,UPDATE,REFERENCES')
      OR EXISTS (SELECT FROM pg_catalog.pg_attribute other
        WHERE other.attrelid=c.oid AND other.attnum > 0 AND NOT other.attisdropped
          AND other.attname <> 'generation'
          AND has_column_privilege('pool_ledger', c.oid, other.attnum, 'SELECT'))) AS "ledgerHasExcessAccess"
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_roles table_owner ON table_owner.oid = c.relowner
    JOIN pg_catalog.pg_attribute generation ON generation.attrelid = c.oid
      AND generation.attname = 'generation' AND generation.attnum > 0
      AND NOT generation.attisdropped
    WHERE c.oid = to_regclass('public.gateway_usage_writer')`;
  return claim;
});

const grantWriterClaimAccess = Effect.gen(function* configureWriterClaim() {
  const sql = yield* SqlClient.SqlClient;
  const claim = yield* inspectWriterClaim;
  if (!claim) {
    return yield* Effect.fail("restart_claim_missing");
  }
  if (claim.ledgerHasExcessAccess) {
    return yield* Effect.fail("restart_claim_permissions");
  }
  if (claim.ownerIsSetup) {
    yield* sql`GRANT SELECT, INSERT ON public.gateway_usage_writer TO pool_writer`;
    yield* sql`GRANT UPDATE(generation) ON public.gateway_usage_writer TO pool_writer`;
    yield* sql`GRANT SELECT(generation) ON public.gateway_usage_writer TO pool_ledger`;
    return;
  }
  if (claim.owner !== "pool_writer") {
    return yield* Effect.fail("restart_claim_missing");
  }
  if (!claim.ledgerCanReadGeneration) {
    return yield* Effect.fail("restart_claim");
  }
});

// The legacy writer owns this relation and can add the one read needed by
// Ledger. On a newly initialised database that grant already exists.
export const grantRestartCoverage = Effect.gen(function* grantCoverage() {
  const sql = yield* SqlClient.SqlClient;
  const claim = yield* inspectWriterClaim;
  if (!claim || claim.caller !== "pool_writer") {
    return yield* Effect.fail("role");
  }
  if (claim.ledgerHasExcessAccess) {
    return yield* Effect.fail("role");
  }
  if (claim.ledgerCanReadGeneration) {
    return "already_available" as const;
  }
  if (claim.owner !== "pool_writer") {
    return yield* Effect.fail("role");
  }
  yield* sql`GRANT SELECT(generation) ON public.gateway_usage_writer TO pool_ledger`;
  return "granted" as const;
});

export const grantRouting = Effect.gen(function* grantRoutingAccess() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`GRANT SELECT, UPDATE ON watch_grant_attempts TO pool_writer`;
  yield* sql`GRANT SELECT, INSERT, UPDATE ON watch_grant_feed TO pool_writer`;
});

// Only the writer creates tables beside the route state. Access and Watch
// bootstrap in their own schemas. The database owner owns the shared objects.
export const permissions = Effect.gen(function* grantPermissions() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ name: string }>`SELECT current_database() AS name`;
  if (!row) {
    return yield* Effect.fail("database");
  }
  const database = sql(row.name);
  yield* sql`REVOKE ALL ON DATABASE ${database} FROM PUBLIC`;
  yield* sql`GRANT CONNECT ON DATABASE ${database} TO pool_writer, pool_access, pool_watch, pool_ledger, pool_tools, pool_sampler`;
  yield* sql`ALTER DATABASE ${database} SET search_path = "$user", public`;
  yield* sql`REVOKE ALL ON SCHEMA public FROM PUBLIC`;
  yield* sql`GRANT USAGE ON SCHEMA public TO pool_writer, pool_ledger, pool_tools, pool_sampler`;
  yield* sql`GRANT CREATE ON SCHEMA public TO pool_writer`;
  yield* sql`CREATE SCHEMA IF NOT EXISTS pool_access`;
  yield* sql`CREATE SCHEMA IF NOT EXISTS pool_watch`;

  // Holding the row, even FOR KEY SHARE, requires UPDATE on at least one column.
  // This column can only ever contain the same value, even with UPDATE ... SET
  // ... = DEFAULT.
  yield* sql`ALTER TABLE pool_leases ADD COLUMN IF NOT EXISTS lock_only boolean GENERATED ALWAYS AS (false) STORED`;
  yield* sql`GRANT SELECT, INSERT, UPDATE ON pool_leases TO pool_writer`;
  yield* sql`GRANT SELECT, UPDATE(lock_only) ON pool_leases TO pool_ledger, pool_sampler`;
  for (const role of ["pool_access", "pool_watch"]) {
    const name = sql(role);
    yield* sql`CREATE OR REPLACE VIEW ${name}.pool_leases AS SELECT pool, owner, generation, expires_at, lock_only FROM public.pool_leases`;
    yield* sql`GRANT SELECT, UPDATE(lock_only) ON ${name}.pool_leases TO ${name}`;
    yield* sql`GRANT USAGE, CREATE ON SCHEMA ${name} TO ${name}`;
  }
  yield* installSamplingMode;
  yield* sql`CREATE OR REPLACE VIEW pool_access.events_admin_outbox AS SELECT operation, outcome FROM public.events_admin_outbox`;
  yield* sql`GRANT INSERT(operation, outcome) ON pool_access.events_admin_outbox TO pool_access`;
  yield* sql`GRANT INSERT(operation, outcome), SELECT, UPDATE(attempts, retry_at), DELETE
    ON public.events_admin_outbox TO pool_writer`;

  yield* sql`GRANT SELECT, INSERT ON ledger_attempts, ledger_intervals, ledger_tool_weeks TO pool_writer`;
  yield* sql`GRANT SELECT ON ledger_rates, ledger_evidence TO pool_writer`;
  yield* sql`GRANT SELECT, INSERT ON gateway_usage_progress, gateway_usage_ranges,
    gateway_usage_admissions, ledger_usage_losses TO pool_writer`;
  yield* sql`GRANT SELECT ON gateway_usage_progress TO pool_ledger`;
  yield* sql`GRANT UPDATE(generation, next_bucket) ON gateway_usage_progress TO pool_writer`;
  yield* sql`GRANT UPDATE(finalized_at) ON gateway_usage_ranges TO pool_writer`;
  yield* grantWriterClaimAccess;
  yield* sql`GRANT SELECT, DELETE ON ledger_attempts, ledger_intervals, ledger_rates, ledger_tool_weeks, ledger_evidence TO pool_ledger`;
  yield* sql`GRANT SELECT, DELETE ON gateway_usage_admissions, gateway_usage_ranges,
    ledger_usage_losses TO pool_ledger`;
  yield* sql`GRANT INSERT ON ledger_rates, ledger_evidence TO pool_ledger`;
  yield* sql`GRANT SELECT ON ledger_tool_weeks TO pool_tools`;
  yield* sql`CREATE OR REPLACE VIEW pool_watch.ledger_intervals AS SELECT bucket, certificate, cells FROM public.ledger_intervals`;
  yield* sql`GRANT SELECT ON pool_watch.ledger_intervals TO pool_watch`;

  yield* grantRouting;
  yield* sql`GRANT SELECT ON watch_alias_scope TO pool_sampler`;
  yield* sql`GRANT SELECT, INSERT ON watch_readings TO pool_sampler`;
  yield* sql`CREATE OR REPLACE VIEW pool_watch.watch_alias_scope AS SELECT id, pin FROM public.watch_alias_scope`;
  yield* sql`CREATE OR REPLACE VIEW pool_watch.watch_readings AS SELECT at_ms, payload, proof FROM public.watch_readings`;
  yield* sql`GRANT SELECT ON pool_watch.watch_alias_scope, pool_watch.watch_readings TO pool_watch`;
  yield* sql`GRANT DELETE ON pool_watch.watch_readings TO pool_watch`;
  yield* sql`GRANT USAGE ON SCHEMA pool_access TO pool_watch`;
});

// The originating worker owns these tables only after it has started.
// Keep the owner's connection out of the running service.
export const linkWorker = (command: string) =>
  Effect.gen(function* linkWorkerTables() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ role: string }>`SELECT current_user AS role`;
    if (command === "grant-enrollment" && row?.role === "pool_access") {
      yield* sql`REVOKE SELECT ON pool_access.access_enrollment FROM pool_watch`;
      yield* sql`GRANT SELECT ON pool_access.verified_enrollment, pool_access.enrollment_status TO pool_watch`;
      const [access] = yield* sql<{
        ok: boolean;
      }>`SELECT has_table_privilege('pool_watch', 'pool_access.verified_enrollment', 'SELECT')
        AND has_table_privilege('pool_watch', 'pool_access.enrollment_status', 'SELECT')
        AND NOT has_any_column_privilege('pool_watch', 'pool_access.access_enrollment', 'SELECT') AS ok`;
      if (access?.ok !== true) {
        return yield* Effect.fail("role");
      }
    } else if (command === "link-enrollment" && row?.role === "pool_watch") {
      yield* sql`CREATE OR REPLACE VIEW pool_watch.access_enrollment AS SELECT team, at_ms, enrolled FROM pool_access.verified_enrollment`;
      yield* sql`CREATE OR REPLACE VIEW pool_watch.access_enrollment_status AS SELECT verified, cutoff FROM pool_access.enrollment_status`;
    } else if (command === "grant-sampling" && row?.role === "pool_writer") {
      yield* sql`GRANT SELECT ON public.gateway_route_state TO pool_sampler`;
      yield* sql`GRANT MAINTAIN ON public.gateway_policy_audit TO pool_sampler`;
      const [sampler] = yield* sql<{ ok: boolean }>`SELECT
        has_table_privilege('pool_sampler', 'public.gateway_route_state', 'SELECT')
        AND has_table_privilege('pool_sampler', 'public.gateway_policy_audit', 'MAINTAIN') AS ok`;
      if (sampler?.ok !== true) {
        return yield* Effect.fail("role");
      }
    } else {
      return yield* Effect.fail("role");
    }
  });
