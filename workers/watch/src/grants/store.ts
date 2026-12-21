import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql";

import { locate } from "./fence.ts";
import type { GrantDecision, GrantProviderSnapshot } from "./policy.ts";

export type GrantAttemptState =
  | "draining"
  | "abandoned"
  | "prepared"
  | "started"
  | "pending_reconciliation"
  | "uncertain"
  | "reconciled"
  | "not_applied"
  | "quarantined";

export interface GrantAttempt {
  readonly attemptId: string;
  /** The router pool and lease generation that last moved the row; null on a row from before. */
  readonly pool: string | null;
  readonly generation: number | null;
  readonly accountId: string;
  readonly grantId: string;
  readonly provider: string;
  readonly state: GrantAttemptState;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly before: GrantProviderSnapshot;
  readonly expected: GrantProviderSnapshot;
  readonly quarantineReason: string | null;
}

export interface GrantDecisionAudit {
  readonly decisionId: string;
  readonly recordedAt: number;
  readonly decision: GrantDecision["kind"];
  readonly reason: string;
  readonly accountId: string | null;
  readonly grantId: string | null;
  readonly provider: string | null;
  readonly redeemAt: number | null;
  readonly blockedDemandBefore: number;
  readonly blockedDemandAfter: number;
  readonly expectedBlockedEvents: number;
}

export interface PrepareGrantAttempt {
  readonly attemptId: string;
  readonly createdAt: number;
  readonly accountId: string;
  readonly grantId: string;
  readonly provider: string;
  readonly audit: GrantDecisionAudit;
  readonly before: GrantProviderSnapshot;
  readonly expected: GrantProviderSnapshot;
}

export interface PreparedAttempt {
  readonly attempt: GrantAttempt;
  readonly created: boolean;
}

export type Reconciliation = "applied" | "not_applied" | "unknown";

const ProviderSnapshotSchema = Schema.Struct({
  remainingGrantCount: Schema.Int,
  windows: Schema.Array(
    Schema.Struct({
      balance: Schema.Finite,
      nextRefillAt: Schema.Finite,
      windowId: Schema.String,
    })
  ),
});

const parseSnapshot = Schema.decodeUnknownSync(ProviderSnapshotSchema);

/** States that keep an account out of routing on every provider until they end. */
export const ACTIVE_STATES = [
  "draining",
  "prepared",
  "started",
  "pending_reconciliation",
  "uncertain",
  "quarantined",
] as const satisfies readonly GrantAttemptState[];

const STATES =
  "'draining', 'abandoned', 'prepared', 'started', 'pending_reconciliation', 'uncertain', 'reconciled', 'not_applied', 'quarantined'";
const ACTIVE = ACTIVE_STATES.map((state) => `'${state}'`).join(", ");

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS watch_grant_attempts (
    attempt_id TEXT PRIMARY KEY,
    pool TEXT,
    generation BIGINT,
    account_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    state TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    drain_deadline TIMESTAMPTZ,
    redemption_outcome TEXT CHECK (redemption_outcome IN ('accepted', 'rejected', 'uncertain')),
    reconciliation TEXT CHECK (reconciliation IN ('applied', 'not_applied', 'unknown')),
    quarantine_reason TEXT,
    before_state TEXT NOT NULL,
    expected_state TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS watch_grant_decisions (
    decision_id TEXT PRIMARY KEY,
    recorded_at BIGINT NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('redeem', 'hold', 'learning')),
    reason TEXT NOT NULL,
    account_id TEXT,
    grant_id TEXT,
    provider TEXT,
    redeem_at BIGINT,
    blocked_demand_before REAL NOT NULL,
    blocked_demand_after REAL NOT NULL,
    expected_blocked_events INTEGER NOT NULL
  )`,
  // The newest generation whose router read this store's exclusions. A drain refuses without
  // its own generation here: otherwise routers might admit onto a draining account.
  `CREATE TABLE IF NOT EXISTS watch_grant_feed (
    pool TEXT PRIMARY KEY,
    generation BIGINT NOT NULL
  )`,
] as const;

// A table from before draining had a plain grant key and no owner. Bring it to the current
// shape once; the index created last marks it done.
const UPGRADE = [
  `ALTER TABLE watch_grant_attempts
    ADD COLUMN IF NOT EXISTS pool TEXT,
    ADD COLUMN IF NOT EXISTS generation BIGINT,
    ADD COLUMN IF NOT EXISTS drain_deadline TIMESTAMPTZ,
    DROP CONSTRAINT IF EXISTS watch_grant_attempts_provider_account_id_grant_id_key,
    DROP CONSTRAINT IF EXISTS watch_grant_attempts_state_check,
    DROP CONSTRAINT IF EXISTS watch_grant_attempts_owner_check,
    ADD CONSTRAINT watch_grant_attempts_state_check CHECK (state IN (${STATES})),
    ADD CONSTRAINT watch_grant_attempts_owner_check CHECK (
      (pool IS NULL) = (generation IS NULL)
      AND (state <> 'draining' OR (pool IS NOT NULL AND drain_deadline IS NOT NULL))
    )`,
  "DROP INDEX IF EXISTS watch_grant_one_active_per_account",
  // One active attempt per account, on any provider: routing excludes the whole account, so a
  // second drain would count no holds while the first one's call is in flight. Slot names
  // belong to a pool: the same name in another pool is another account.
  `CREATE UNIQUE INDEX IF NOT EXISTS watch_grant_attempts_one_active
    ON watch_grant_attempts (pool, account_id) WHERE state IN (${ACTIVE})`,
  `CREATE INDEX IF NOT EXISTS watch_grant_attempts_recovery
    ON watch_grant_attempts (state, updated_at)`,
  `CREATE INDEX IF NOT EXISTS watch_grant_attempts_pool
    ON watch_grant_attempts (pool, state)`,
  // An abandoned attempt never reached the provider, so the same grant may be tried again.
  `CREATE UNIQUE INDEX watch_grant_attempts_grant_once
    ON watch_grant_attempts (pool, provider, account_id, grant_id) WHERE state <> 'abandoned'`,
] as const;

/**
 * Creates the append-only decision audit and once-only attempt ledger, PostgreSQL only. Run it
 * before routing starts with grants: the exclusion feed refuses while the table is missing.
 */
export const migrateGrantStore = Effect.gen(function* migrateGrantStoreRun() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* migrateInTransaction() {
      // Two starting writers would race on IF NOT EXISTS.
      yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('watch_grant_attempts'))`;
      for (const statement of SCHEMA) {
        yield* sql.unsafe(statement);
      }
      const [done] = yield* sql<{ done: boolean }>`SELECT
        pg_catalog.to_regclass('watch_grant_attempts_grant_once') IS NOT NULL AS done`;
      if (done?.done === true) {
        return;
      }
      for (const statement of UPGRADE) {
        yield* sql.unsafe(statement);
      }
    })
  );
});

/** Appends one decision. `schema` is PostgreSQL's own quoting of the schema to write in. */
export const auditInsert = (audit: GrantDecisionAudit, schema?: string) =>
  Effect.gen(function* auditInsertRun() {
    const sql = yield* SqlClient.SqlClient;
    const table =
      schema === undefined
        ? sql`watch_grant_decisions`
        : sql`${sql.literal(schema)}.watch_grant_decisions`;
    yield* sql`
      INSERT INTO ${table} (
        decision_id, recorded_at, decision, reason, account_id, grant_id,
        provider, redeem_at, blocked_demand_before, blocked_demand_after,
        expected_blocked_events
      ) VALUES (
        ${audit.decisionId}, ${audit.recordedAt}, ${audit.decision}, ${audit.reason},
        ${audit.accountId}, ${audit.grantId}, ${audit.provider}, ${audit.redeemAt},
        ${audit.blockedDemandBefore}, ${audit.blockedDemandAfter}, ${audit.expectedBlockedEvents}
      ) ON CONFLICT (decision_id) DO NOTHING
    `;
  });

/** Records a policy result that did not create an attempt, such as a hold or future wait. */
export const recordGrantDecisionAudit = (audit: GrantDecisionAudit) =>
  Effect.gen(function* recordGrantDecisionAuditRun() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(auditInsert(audit));
  });

// PostgreSQL returns BIGINT as bigint. Other drivers can return decimal text
// or numbers. Never round a stored time into a different recovery boundary.
const AttemptTime = Schema.Union([Schema.BigInt, Schema.Int, Schema.String]);
const isAttemptTime = Schema.is(AttemptTime);

export const attemptTime = (value: typeof AttemptTime.Type) => {
  if (isAttemptTime(value)) {
    const time = Number(value);
    if (Number.isSafeInteger(time) && String(time) === String(value)) {
      return time;
    }
  }
  throw new RangeError("Invalid grant attempt timestamp");
};

export interface AttemptRow {
  readonly attempt_id: string;
  readonly pool: string | null;
  readonly generation: typeof AttemptTime.Type | null;
  readonly account_id: string;
  readonly grant_id: string;
  readonly provider: string;
  readonly state: GrantAttemptState;
  readonly created_at: typeof AttemptTime.Type;
  readonly updated_at: typeof AttemptTime.Type;
  readonly before_state: string;
  readonly expected_state: string;
  readonly quarantine_reason: string | null;
}

export const mapAttempt = (row: AttemptRow): GrantAttempt => ({
  accountId: row.account_id,
  pool: row.pool,
  generation: row.generation === null ? null : attemptTime(row.generation),
  attemptId: row.attempt_id,
  createdAt: attemptTime(row.created_at),
  grantId: row.grant_id,
  before: parseSnapshot(JSON.parse(row.before_state)),
  expected: parseSnapshot(JSON.parse(row.expected_state)),
  quarantineReason: row.quarantine_reason,
  provider: row.provider,
  state: row.state,
  updatedAt: attemptTime(row.updated_at),
});

export const ATTEMPT_COLUMNS =
  "attempt_id, pool, generation, account_id, grant_id, provider, state, created_at, updated_at, before_state, expected_state, quarantine_reason";

// Reads find the table as writes and routers do, beside the route state.
const attempts = Effect.gen(function* attemptTable() {
  const sql = yield* SqlClient.SqlClient;
  const schema = yield* locate("beside");
  return sql`${sql.literal(schema)}.watch_grant_attempts`;
});

/** Reads the pool's attempt for an account and provider grant that was not abandoned, if any. */
export const findGrantAttempt = (
  pool: string,
  provider: string,
  accountId: string,
  grantId: string
) =>
  Effect.gen(function* findGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<AttemptRow>`
      SELECT ${sql.literal(ATTEMPT_COLUMNS)}
      FROM ${yield* attempts}
      WHERE pool = ${pool} AND provider = ${provider} AND account_id = ${accountId}
        AND grant_id = ${grantId} AND state <> 'abandoned'
    `;
    const [row] = rows;
    return row === undefined ? undefined : mapAttempt(row);
  });

/** Reads the account's in-flight grant on any provider, which must finish before another begins. */
export const findActiveGrantAttempt = (pool: string, accountId: string) =>
  Effect.gen(function* findActiveGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<AttemptRow>`
      SELECT ${sql.literal(ATTEMPT_COLUMNS)}
      FROM ${yield* attempts}
      WHERE pool = ${pool} AND account_id = ${accountId}
        AND state IN ${sql.in(ACTIVE_STATES)}
      ORDER BY created_at, attempt_id LIMIT 1
    `;
    const [row] = rows;
    return row === undefined ? undefined : mapAttempt(row);
  });
