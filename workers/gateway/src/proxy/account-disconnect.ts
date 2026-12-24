// A destructive clear can supersede a quarantined swap. Keep both holds
// until exact readback, including through interruption and lease replacement.
import { randomUUID } from "node:crypto";

import { Effect, Schedule, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { recordAdminAudit } from "events/admin";
import type { Generation } from "iii-effect-adapters/generation";

import { AccountBlocked } from "./account-blocked.ts";
import { journalTable, lockSlot } from "./account-drain.ts";
import type { Drain } from "./account-drain.ts";
import { checkGrant } from "./grant-check.ts";

type Sql = SqlClient.SqlClient;
type Transaction = <A, E>(
  body: Effect.Effect<A, E, Sql>
) => Effect.Effect<A, unknown>;
type Journal = Effect.Success<ReturnType<typeof journalTable>>;
const blocked = Effect.fail(new AccountBlocked());

// Additive only, so the previous release's writer keeps starting and
// writing on a journal this one has used: one nullable column and a phase
// check widened to a superset. The unique index for open changes stays
// exactly as it was, so there is only ever one unresolved row per slot.
export const disconnectSchema = ({ table, regclass }: Journal) =>
  Effect.gen(function* upgrade() {
    const sql = yield* SqlClient.SqlClient;
    const [current] = yield* sql<{
      present: boolean;
      widened: boolean;
      unknown: boolean;
    }>`SELECT
     EXISTS(
       SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=${regclass}
       AND attname='disconnect_actor' AND NOT attisdropped
     ) AS present,
     EXISTS(
       SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=${regclass}
       AND conname='pool_account_audit_phase_check'
       AND pg_catalog.pg_get_constraintdef(oid) LIKE '%superseded%'
     ) AS widened,
     EXISTS(
       SELECT 1 FROM pg_catalog.pg_index i
       JOIN pg_catalog.pg_class x ON x.oid=i.indexrelid
       WHERE i.indrelid=${regclass} AND (x.relname='pool_account_disconnect'
         OR pg_catalog.pg_get_expr(i.indpred, i.indrelid) LIKE '%disconnecting%')
     ) OR EXISTS(
       SELECT 1 FROM pg_catalog.pg_constraint WHERE conrelid=${regclass}
       AND pg_catalog.pg_get_constraintdef(oid) LIKE '%disconnect_actor%'
     ) AS unknown`;
    // A journal shaped by an unreleased candidate (an index on phase, or a
    // check coupling phase with the actor) is not one this writer can use.
    if (!current || current.unknown) {
      return yield* blocked;
    }
    if (current.present && current.widened) {
      return;
    }
    yield* sql`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS disconnect_actor text,
     DROP CONSTRAINT IF EXISTS pool_account_audit_phase_check,
     ADD CONSTRAINT pool_account_audit_phase_check CHECK (phase IN
       ('draining','pending','claimed','abandoned','disconnecting','disconnected','superseded'))`;
  });

export interface DisconnectWork<R> {
  readonly account: string;
  readonly actor: string;
  readonly stopping: () => boolean;
  /** Whether there is anything to clear. A store that can't say so is
   * `unknown`: an account already signed out then stays as it is. */
  readonly pending: Effect.Effect<boolean | "unknown", unknown, R>;
  readonly cut: () => void;
  readonly forget: Effect.Effect<void, unknown, R>;
  readonly clear: Effect.Effect<void, unknown, R>;
  readonly record: (actor: string) => Effect.Effect<void, unknown, Sql>;
  /** `performance.now()` by which the work after the hold must answer. */
  readonly deadline?: number | undefined;
}

export const disconnectJournal = (
  token: Generation,
  drain: Drain | undefined,
  transaction: Transaction,
  checkProducer: (journal: Journal) => Effect.Effect<void, unknown, Sql>
) => {
  const gates = new Map(
    drain?.accounts.map((account) => [account, Semaphore.makeUnsafe(1)])
  );
  return <R>(work: DisconnectWork<R>) => {
    const { account, actor, stopping } = work;
    const gate = gates.get(account);
    if (!gate || !drain || !actor) {
      return blocked;
    }
    const locked = Effect.gen(function* locked() {
      if (stopping()) {
        return yield* blocked;
      }
      const count = yield* lockSlot(token, account, drain);
      const journal = yield* journalTable("reserve");
      yield* checkProducer(journal);
      yield* checkGrant(token.pool, account, drain);
      if (stopping()) {
        return yield* blocked;
      }
      return { table: journal.table, count, sql: yield* SqlClient.SqlClient };
    });
    const reserve = (pending: boolean | "unknown") =>
      transaction(
        Effect.gen(function* reserveSlot() {
          const { table, sql } = yield* locked;
          const rows = yield* sql<{ id: string; phase: string }>`
      SELECT id,phase FROM ${table}
      WHERE pool=${token.pool} AND account=${account}
      AND (phase IN ('disconnecting','disconnected') OR outcome IS NULL
        OR (outcome='uncertain' AND reconciled_at IS NULL))
      FOR UPDATE`;
          const open = rows.find((row) => row.phase === "disconnecting");
          if (open) {
            return open.id;
          }
          if (
            pending !== true &&
            rows.length === 1 &&
            rows[0]?.phase === "disconnected"
          ) {
            return;
          }
          // The hold takes the slot's one open row. An earlier change, still
          // in flight or uncertain, is reconciled in the same transaction:
          // the slot is excluded throughout, and that change's own late
          // completion finds its row resolved and refuses.
          yield* sql`UPDATE ${table} SET outcome='uncertain',resolved_at=COALESCE(resolved_at,clock_timestamp()),
      reconciled_at=clock_timestamp(),claim_digest=NULL
      WHERE pool=${token.pool} AND account=${account}
      AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`;
          const id = randomUUID();
          yield* sql`INSERT INTO ${table}
      (id,pool,generation,account,operation,phase,disconnect_actor)
      VALUES (${id},${token.pool},${token.generation},${account},'account.retire','disconnecting',${actor})`;
          return id;
        })
      );
    return Effect.gen(function* disconnect() {
      // A queued retry can outlive the lease proof it arrived with.
      if (stopping()) {
        return yield* blocked;
      }
      const pending = yield* work.pending;
      if (stopping()) {
        return yield* blocked;
      }
      const id = yield* reserve(pending);
      if (id === undefined) {
        return "disconnected" as const;
      }
      // The committed hold cancels local work even during suspension.
      work.cut();
      // The hold survives a timeout and a pause. Only a new administrator
      // request on a writer that still holds the pool can complete it. No
      // network operation runs under a database lock.
      const prepare = Effect.gen(function* prepare() {
        if (stopping()) {
          return yield* blocked;
        }
        yield* transaction(locked.pipe(Effect.map(({ count }) => count))).pipe(
          Effect.repeat({
            while: (count) => count > 0,
            schedule: Schedule.spaced(50),
          }),
          Effect.timeout(drain.drainMs)
        );
        if (stopping()) {
          return yield* blocked;
        }
        yield* work.forget;
        if (stopping()) {
          return yield* blocked;
        }
        yield* work.clear;
      });
      // Once the hold is written, the waits before the clear stop at the
      // caller's deadline and answer disconnecting. That deadline never cuts
      // the confirming transaction short. A failure of the transaction itself,
      // a lost commit acknowledgement included, also reads disconnecting, and
      // a repeat confirms it. Only the route's own limit or a runtime drain
      // can still cut the whole call, which the caller then reads as unknown.
      const left =
        work.deadline === undefined
          ? undefined
          : Math.floor(work.deadline - performance.now());
      const bounded =
        left === undefined
          ? prepare
          : prepare.pipe(Effect.timeout(Math.max(0, left)));
      const apply = Effect.gen(function* apply() {
        yield* bounded;
        return yield* transaction(
          Effect.gen(function* resolve() {
            const { sql, table, count } = yield* locked;
            if (count !== 0) {
              return yield* blocked;
            }
            // Only the exact disconnect resolves its hold. A previous release
            // may have marked it uncertain at its own startup; it is still
            // this hold, and still excluded until here.
            const [intent] = yield* sql<{ disconnect_actor: string }>`
         UPDATE ${table} SET phase='disconnected',outcome='applied',
         resolved_at=clock_timestamp(),reconciled_at=NULL
         WHERE pool=${token.pool} AND account=${account} AND id=${id}
         AND phase='disconnecting' RETURNING disconnect_actor`;
            if (!intent) {
              return yield* blocked;
            }
            yield* sql`UPDATE ${table} SET phase='superseded'
         WHERE pool=${token.pool} AND account=${account} AND phase='disconnected' AND id<>${id}`;
            yield* sql`UPDATE ${table} SET outcome='uncertain',resolved_at=COALESCE(resolved_at,clock_timestamp()),
         reconciled_at=clock_timestamp(),claim_digest=NULL
         WHERE pool=${token.pool} AND account=${account}
         AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`;
            yield* recordAdminAudit({
              operation: "account.retire",
              outcome: "applied",
            });
            yield* work.record(intent.disconnect_actor);
            return intent.disconnect_actor === actor
              ? ("disconnected" as const)
              : ("completed" as const);
          })
        );
      });
      return yield* apply.pipe(
        Effect.orElseSucceed(() => "disconnecting" as const)
      );
    }).pipe(gate.withPermits(1));
  };
};
