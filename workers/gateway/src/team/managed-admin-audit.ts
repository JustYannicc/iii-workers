// pool_admin_audit: who did which administrator step on the pool, and how it
// ended (contract v3.3, "Audit"). It lives in pools' own database beside the
// route state, is created and written by the pools worker's role under its
// lease, and holds no session, key, body, URL, state, callback or token:
// only the pool, the Access caller id, a fixed action, an account slot where
// the step has one, a fixed outcome and the time.
import { Effect, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { fenced, lockCreation } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

export type AdminAction =
  | "accounts.disconnect"
  | "keys.list"
  | "keys.revoke"
  | "sign-in.start"
  | "sign-in.complete"
  | "sign-in.status"
  | "models.read"
  | "models.set-enabled";

export type AdminOutcome = "ok" | "refused" | "blocked" | "uncertain";

export interface AdminEntry {
  readonly actor: string;
  readonly action: AdminAction;
  readonly account: string | null;
  readonly outcome: AdminOutcome;
}

export type RecordAdmin = (
  entry: AdminEntry,
  signal: AbortSignal
) => Promise<void>;

// The outcome of the step as the caller saw it. uncertain is reserved for a
// step that may have applied.
export const outcomeOf = (status: number): AdminOutcome => {
  if (status === 200) {
    return "ok";
  }
  if (status === 409) {
    return "blocked";
  }
  // Only a 502 may have applied; a 503 changed nothing.
  return status === 502 ? "uncertain" : "refused";
};

const create = Effect.gen(function* createAudit() {
  const sql = yield* SqlClient.SqlClient;
  yield* lockCreation("pool_admin_audit");
  yield* sql`CREATE TABLE IF NOT EXISTS pool_admin_audit (
    pool text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL CHECK (action IN ('keys.list','keys.revoke',
      'sign-in.start','sign-in.complete','sign-in.status','accounts.disconnect',
      'models.read','models.set-enabled')),
    account text,
    outcome text NOT NULL CHECK (outcome IN ('ok','refused','blocked','uncertain')),
    at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`;
  const [old] = yield* sql<{ legacy: boolean }>`SELECT EXISTS(
    SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid='pool_admin_audit'::regclass
      AND conname='pool_admin_audit_action_check'
      AND pg_catalog.pg_get_constraintdef(oid) NOT LIKE '%accounts.disconnect%'
  ) AS legacy`;
  if (old?.legacy === true) {
    yield* sql`ALTER TABLE pool_admin_audit DROP CONSTRAINT pool_admin_audit_action_check,
      ADD CONSTRAINT pool_admin_audit_action_check CHECK (action IN ('keys.list','keys.revoke',
      'sign-in.start','sign-in.complete','sign-in.status','accounts.disconnect',
      'models.read','models.set-enabled'))`;
  }
});

// Writes one row under the lease. The first write also creates the table if
// it is missing; a failed write creates nothing and is tried again next time.
export const adminJournal = (token: Generation) => {
  const first = Semaphore.makeUnsafe(1);
  let created = false;
  return (entry: AdminEntry) => {
    const write = fenced(
      token,
      Effect.gen(function* insertEntry() {
        const sql = yield* SqlClient.SqlClient;
        if (!created) {
          yield* create;
          yield* sql.afterCommit(
            Effect.sync(() => {
              created = true;
            })
          );
        }
        yield* sql`INSERT INTO pool_admin_audit (pool, actor, action, account, outcome)
          VALUES (${token.pool}, ${entry.actor}, ${entry.action}, ${entry.account}, ${entry.outcome})`;
      })
    );
    return Effect.suspend(() =>
      created ? write : first.withPermits(1)(write)
    );
  };
};
