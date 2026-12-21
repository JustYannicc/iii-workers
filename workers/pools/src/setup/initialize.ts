import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { createLeaseTable } from "iii-effect-adapters/generation";
import { initialize as initializeLedger } from "ledger/ingest";

import { initializeAdminAuditInTransaction } from "../../../events/src/admin.ts";
import { findGrantStore } from "../../../gateway/src/team/grant-recovery.ts";
import { initializeWriterClaim } from "../../../gateway/src/team/usage-progress.ts";
import { initializeUsageStorage } from "../../../gateway/src/team/usage-storage.ts";
import { evidenceTable } from "../../../ledger/src/evidence-intake.ts";
import { initialize as initializeHistory } from "../../../watch/src/collector.ts";
import { migrateGrantStore } from "../../../watch/src/grants/coordinator.ts";
import { ACTIVE_STATES } from "../../../watch/src/grants/store.ts";
import { grantRouting, permissions } from "./permissions.ts";

const requireOwner = Effect.gen(function* requireDatabaseOwner() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ ok: boolean }>`SELECT
    current_user = pg_get_userbyid(datdba) AND
    (SELECT count(*)=6 FROM pg_roles r
      WHERE rolname IN ('pool_writer','pool_access','pool_watch','pool_ledger','pool_tools','pool_sampler')
        AND rolcanlogin AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid)
        AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole=r.oid
          AND setdatabase IN (0, d.oid) AND EXISTS (
            SELECT FROM unnest(setconfig) setting WHERE setting LIKE 'search_path=%'))) AND
    current_user NOT IN ('pool_writer','pool_access','pool_watch','pool_ledger','pool_tools','pool_sampler')
    AND current_setting('server_version_num')::int >= 180000 AS ok
    FROM pg_database d WHERE datname = current_database()`;
  if (row?.ok !== true) {
    return yield* Effect.fail("owner");
  }
  // Serialize setup with the Events bootstrap. Each library owns its
  // creation locks. READ COMMITTED gives a waiter a fresh catalog snapshot.
  yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(173047, 1)`;
  yield* sql`SET LOCAL search_path = public`;
  yield* sql`SET LOCAL row_security = off`;
});

// A bootstrap is never a restore. Refuse a partial installation instead of
// establishing a new alias pin or an empty exclusion feed over lost history.
const checkInstallation = Effect.gen(function* checkInstallation() {
  const sql = yield* SqlClient.SqlClient;
  const [state] = yield* sql<{ fresh: boolean; complete: boolean }>`SELECT
    NOT EXISTS (SELECT FROM pg_class WHERE relnamespace='public'::regnamespace)
      AND to_regnamespace('pool_watch') IS NULL AND to_regnamespace('pool_access') IS NULL AS fresh,
    (SELECT count(*)=16 FROM pg_class
      WHERE relnamespace='public'::regnamespace AND relkind='r'
        AND relowner=current_user::regrole AND NOT relrowsecurity
        AND relname IN ('pool_leases','events_admin_outbox','ledger_attempts',
          'ledger_intervals','ledger_rates','ledger_tool_weeks','ledger_evidence',
          'gateway_usage_progress','gateway_usage_ranges','gateway_usage_admissions','ledger_usage_losses',
          'watch_alias_scope','watch_readings','watch_grant_attempts',
          'watch_grant_decisions','watch_grant_feed')) AND
    to_regclass('public.events_admin_due') IS NOT NULL AND
    to_regclass('public.ledger_attempt_bucket') IS NOT NULL AND
    to_regclass('public.gateway_usage_admission_bucket') IS NOT NULL AND
    to_regclass('public.ledger_usage_loss_generation') IS NOT NULL AND
    (SELECT count(*)=2 FROM pg_namespace WHERE nspname IN ('pool_access','pool_watch')
      AND nspowner=current_user::regrole) AS complete`;
  if (!state || !(state.fresh || state.complete)) {
    return yield* Effect.fail("partial");
  }
  if (state.complete) {
    yield* stopped;
  }
});

const stopped = Effect.gen(function* checkStopped() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`LOCK TABLE pool_leases IN SHARE MODE`;
  const [lease] = yield* sql<{ active: boolean }>`SELECT EXISTS (
      SELECT FROM pool_leases WHERE expires_at > clock_timestamp()) AS active`;
  if (lease?.active !== false) {
    return yield* Effect.fail("active");
  }
});

// A claim can be added to an unused earlier setup. Once any writer has held
// a lease, its missing claim is lost history and init must leave it alone.
const checkWriterClaimHistory = Effect.gen(function* preserveWriterClaim() {
  const sql = yield* SqlClient.SqlClient;
  const [claim] = yield* sql<{ present: boolean }>`SELECT
    to_regclass('public.gateway_usage_writer') IS NOT NULL AS present`;
  if (!claim || claim.present) {
    return;
  }
  const [used] = yield* sql<{ started: boolean }>`SELECT EXISTS (
    SELECT FROM pool_leases) AS started`;
  if (used?.started === true) {
    return yield* Effect.fail("restart_claim_missing");
  }
});

// A pre-drain store has no pool column or feed. Never replace a feed
// missing from a store that has already been migrated.
export const upgradeGrants = Effect.gen(function* upgradeGrantTables() {
  yield* requireOwner;
  yield* stopped;
  const sql = yield* SqlClient.SqlClient;
  const [state] = yield* sql<{ valid: boolean }>`SELECT
    (SELECT count(*)=2 FROM pg_class WHERE relnamespace='public'::regnamespace
      AND relname IN ('watch_grant_attempts','watch_grant_decisions')
      AND relkind='r' AND relowner=current_user::regrole AND NOT relrowsecurity)
    AND (EXISTS (SELECT FROM pg_class WHERE oid=to_regclass('watch_grant_feed')
      AND relkind='r' AND relowner=current_user::regrole AND NOT relrowsecurity)
      OR (to_regclass('watch_grant_attempts_grant_once') IS NULL
        AND NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('watch_grant_attempts')
          AND attname IN ('pool','generation','drain_deadline')))) AS valid`;
  if (state?.valid !== true || !(yield* findGrantStore)) {
    return yield* Effect.fail("partial");
  }
  yield* migrateGrantStore;
  yield* grantRouting;
});

export const initialize = Effect.gen(function* prepareDatabase() {
  yield* requireOwner;
  yield* checkInstallation;
  yield* findGrantStore;
  yield* createLeaseTable;
  yield* initializeAdminAuditInTransaction;
  // The managed writer creates the whole usage group through openOutbox.
  // Here we call Ledger directly, so take the same group lock first.
  const sql = yield* SqlClient.SqlClient;
  yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ledger_rates'))`;
  yield* initializeLedger;
  yield* checkWriterClaimHistory;
  // The definition is shared with the standalone writer's first-use path.
  // Keeping it here makes the claim available before managed runtime starts.
  yield* initializeWriterClaim;
  yield* initializeUsageStorage;
  yield* evidenceTable;
  yield* initializeHistory;
  yield* migrateGrantStore;
  // The router refuses legacy holds with no pool. Catch them before
  // the writer can spend generation one without committing a route row.
  const held = yield* sql`SELECT 1 FROM watch_grant_attempts
    WHERE pool IS NULL AND state IN ${sql.in(ACTIVE_STATES)} LIMIT 1`;
  if (held.length > 0) {
    return yield* Effect.fail("held");
  }
  yield* permissions;
});
