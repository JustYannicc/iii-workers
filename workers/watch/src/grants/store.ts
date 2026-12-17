import { Effect } from "effect";
import * as Schema from "effect/Schema";
import { SqlClient } from "effect/sql";

import type { GrantDecision, GrantProviderSnapshot } from "./policy.ts";

export type GrantAttemptState =
  | "prepared"
  | "started"
  | "pending_reconciliation"
  | "uncertain"
  | "reconciled"
  | "not_applied"
  | "quarantined";

export interface GrantAttempt {
  readonly attemptId: string;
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

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS watch_grant_attempts (
    attempt_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    grant_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'reconciled', 'not_applied', 'quarantined')),
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    redemption_outcome TEXT CHECK (redemption_outcome IN ('accepted', 'rejected', 'uncertain')),
    reconciliation TEXT CHECK (reconciliation IN ('applied', 'not_applied', 'unknown')),
    quarantine_reason TEXT,
    before_state TEXT NOT NULL,
    expected_state TEXT NOT NULL,
    UNIQUE (provider, account_id, grant_id)
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS watch_grant_one_active_per_account
    ON watch_grant_attempts (provider, account_id)
    WHERE state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'quarantined')`,
  `CREATE INDEX IF NOT EXISTS watch_grant_attempts_recovery
    ON watch_grant_attempts (state, updated_at)`,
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
] as const;

/** Creates the append-only decision audit and once-only attempt ledger. */
export const migrateGrantStore = Effect.gen(function* migrateGrantStoreRun() {
  const sql = yield* SqlClient.SqlClient;
  for (const statement of SCHEMA) {
    yield* sql.unsafe(statement);
  }
});

const auditInsert = (audit: GrantDecisionAudit) =>
  Effect.gen(function* auditInsertRun() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO watch_grant_decisions (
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

const mapAttempt = (row: {
  readonly attempt_id: string;
  readonly account_id: string;
  readonly grant_id: string;
  readonly provider: string;
  readonly state: GrantAttemptState;
  readonly created_at: number;
  readonly updated_at: number;
  readonly before_state: string;
  readonly expected_state: string;
  readonly quarantine_reason: string | null;
}): GrantAttempt => ({
  accountId: row.account_id,
  attemptId: row.attempt_id,
  createdAt: row.created_at,
  grantId: row.grant_id,
  before: parseSnapshot(JSON.parse(row.before_state)),
  expected: parseSnapshot(JSON.parse(row.expected_state)),
  quarantineReason: row.quarantine_reason,
  provider: row.provider,
  state: row.state,
  updatedAt: row.updated_at,
});

/** Reads the unique attempt for an account and provider grant. */
export const findGrantAttempt = (
  provider: string,
  accountId: string,
  grantId: string
) =>
  Effect.gen(function* findGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      attempt_id: string;
      account_id: string;
      grant_id: string;
      provider: string;
      state: GrantAttemptState;
      created_at: number;
      updated_at: number;
      before_state: string;
      expected_state: string;
      quarantine_reason: string | null;
    }>`
      SELECT attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
             before_state, expected_state, quarantine_reason
      FROM watch_grant_attempts
      WHERE provider = ${provider} AND account_id = ${accountId} AND grant_id = ${grantId}
    `;
    const [row] = rows;
    return row === undefined ? undefined : mapAttempt(row);
  });

/** Reads the account-wide in-flight grant, if one must finish before another may begin. */
export const findActiveGrantAttempt = (provider: string, accountId: string) =>
  Effect.gen(function* findActiveGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      attempt_id: string;
      account_id: string;
      grant_id: string;
      provider: string;
      state: GrantAttemptState;
      created_at: number;
      updated_at: number;
      before_state: string;
      expected_state: string;
      quarantine_reason: string | null;
    }>`
      SELECT attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
             before_state, expected_state, quarantine_reason
      FROM watch_grant_attempts
      WHERE provider = ${provider} AND account_id = ${accountId}
        AND state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'quarantined')
      ORDER BY created_at, attempt_id LIMIT 1
    `;
    const [row] = rows;
    return row === undefined ? undefined : mapAttempt(row);
  });

/**
 * Persists an attempt as `prepared` before the external redemption boundary. The caller moves it
 * to `started` immediately before making the one permitted provider call. The unique account/grant
 * key prevents a second attempt after a restart. A partial account index blocks another grant
 * attempt while any earlier attempt is active or quarantined.
 */
export const prepareGrantAttempt = (input: PrepareGrantAttempt) =>
  Effect.gen(function* prepareGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql.withTransaction(
      Effect.gen(function* prepareInTransaction() {
        yield* auditInsert(input.audit);
        const inserted = yield* sql<{
          attempt_id: string;
          account_id: string;
          grant_id: string;
          provider: string;
          state: GrantAttemptState;
          created_at: number;
          updated_at: number;
          before_state: string;
          expected_state: string;
          quarantine_reason: string | null;
        }>`
          INSERT INTO watch_grant_attempts (
            attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
            before_state, expected_state
          ) VALUES (
            ${input.attemptId}, ${input.accountId}, ${input.grantId}, ${input.provider},
            'prepared', ${input.createdAt}, ${input.createdAt},
            ${JSON.stringify(input.before)}, ${JSON.stringify(input.expected)}
          ) ON CONFLICT DO NOTHING
          RETURNING attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
                    before_state, expected_state, quarantine_reason
        `;
        if (inserted[0] !== undefined) {
          return { attempt: mapAttempt(inserted[0]), created: true };
        }
        const rows = yield* sql<{
          attempt_id: string;
          account_id: string;
          grant_id: string;
          provider: string;
          state: GrantAttemptState;
          created_at: number;
          updated_at: number;
          before_state: string;
          expected_state: string;
          quarantine_reason: string | null;
        }>`
          SELECT attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
                 before_state, expected_state, quarantine_reason
          FROM watch_grant_attempts
          WHERE provider = ${input.provider} AND account_id = ${input.accountId}
            AND (grant_id = ${input.grantId} OR state IN ('prepared', 'started', 'pending_reconciliation', 'uncertain', 'quarantined'))
          ORDER BY CASE WHEN grant_id = ${input.grantId} THEN 0 ELSE 1 END, created_at
          LIMIT 1
        `;
        const existing =
          rows[0] === undefined ? undefined : mapAttempt(rows[0]);
        if (existing === undefined) {
          return yield* Effect.die(
            new Error("Grant attempt conflict had no existing row")
          );
        }
        return { attempt: existing, created: false };
      })
    );
  });

/** Records one monotone attempt state transition and the provider's non-sensitive outcome. */
export const transitionGrantAttempt = (
  attemptId: string,
  from: readonly GrantAttemptState[],
  to: GrantAttemptState,
  at: number,
  redemptionOutcome: "accepted" | "rejected" | "uncertain" | null = null,
  reconciliation: Reconciliation | null = null,
  quarantineReason: string | null = null
) =>
  Effect.gen(function* transitionGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ attempt_id: string }>`
      UPDATE watch_grant_attempts
      SET state = ${to}, updated_at = ${at},
          redemption_outcome = COALESCE(${redemptionOutcome}, redemption_outcome),
          reconciliation = COALESCE(${reconciliation}, reconciliation)
          , quarantine_reason = CASE WHEN ${to} = 'quarantined' THEN ${quarantineReason} ELSE NULL END
          WHERE attempt_id = ${attemptId} AND state IN ${sql.in(from)}
      RETURNING attempt_id
    `;
    return rows.length > 0;
  });

/** Removes only a prepared row whose external call has not started, while its account fence is held. */
export const clearPreparedGrantAttempt = (attemptId: string) =>
  Effect.gen(function* clearPreparedGrantAttemptRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ attempt_id: string }>`
      DELETE FROM watch_grant_attempts
      WHERE attempt_id = ${attemptId} AND state = 'prepared'
      RETURNING attempt_id
    `;
    return rows.length > 0;
  });

/** Lists work that needs reconciliation after a restart. */
export const listGrantAttemptsForRecovery = Effect.gen(
  function* listGrantAttemptsForRecoveryRun() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      attempt_id: string;
      account_id: string;
      grant_id: string;
      provider: string;
      state: GrantAttemptState;
      created_at: number;
      updated_at: number;
      before_state: string;
      expected_state: string;
      quarantine_reason: string | null;
    }>`
    SELECT attempt_id, account_id, grant_id, provider, state, created_at, updated_at,
           before_state, expected_state, quarantine_reason
    FROM watch_grant_attempts
    WHERE state IN ('started', 'pending_reconciliation', 'uncertain', 'quarantined')
    ORDER BY updated_at, attempt_id
  `;
    return rows.map(mapAttempt);
  }
);
