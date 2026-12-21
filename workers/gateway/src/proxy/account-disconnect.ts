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

export const disconnectSchema = ({ table, regclass }: Journal) =>
  Effect.gen(function* upgrade() {
    const sql = yield* SqlClient.SqlClient;
    const [column] = yield* sql<{
      present: boolean;
      prior: string;
    }>`SELECT EXISTS(
     SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=${regclass}
     AND attname='disconnect_actor' AND NOT attisdropped
   ) AS present, pg_catalog.quote_ident(n.nspname) || '.pool_account_unresolved' AS prior
   FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
   WHERE c.oid=${regclass}`;
    if (!column) {
      return yield* blocked;
    }
    if (column.present) {
      return;
    }
    yield* sql`ALTER TABLE ${table} ADD COLUMN disconnect_actor text,
     DROP CONSTRAINT pool_account_audit_phase_check,
     ADD CONSTRAINT pool_account_audit_phase_check CHECK (
       (phase IN ('draining','pending','claimed','abandoned') AND disconnect_actor IS NULL) OR
       (operation='account.retire' AND disconnect_actor IS NOT NULL AND
         ((phase='disconnecting' AND outcome IS NULL) OR
           (phase IN ('disconnected','superseded') AND outcome IS NOT DISTINCT FROM 'applied'))))`;
    // The old mutation remains visible to recovery and cannot be replaced
    // by another ordinary mutation while a disconnect is outstanding.
    yield* sql`DROP INDEX ${sql.literal(column.prior)}`;
    yield* sql`CREATE UNIQUE INDEX pool_account_unresolved ON ${table}(pool,account)
     WHERE phase <> 'disconnecting' AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`;
    yield* sql`CREATE UNIQUE INDEX pool_account_disconnect ON ${table}(pool,account)
     WHERE phase='disconnecting'`;
  });

export interface DisconnectWork<R> {
  readonly account: string;
  readonly actor: string;
  readonly stopping: () => boolean;
  readonly pending: Effect.Effect<boolean, unknown, R>;
  readonly cut: () => void;
  readonly forget: Effect.Effect<void, unknown, R>;
  readonly clear: Effect.Effect<void, unknown, R>;
  readonly record: (actor: string) => Effect.Effect<void, unknown, Sql>;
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
    const reserve = (pending: boolean) =>
      transaction(
        Effect.gen(function* reserveSlot() {
          const { table, sql } = yield* locked;
          const rows = yield* sql<{ id: string; phase: string }>`
      SELECT id,phase FROM ${table}
      WHERE pool=${token.pool} AND account=${account}
      AND (phase='disconnected' OR outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))
      FOR UPDATE`;
          const open = rows.find((row) => row.phase === "disconnecting");
          if (open) {
            return open.id;
          }
          if (
            !pending &&
            rows.length === 1 &&
            rows[0]?.phase === "disconnected"
          ) {
            return;
          }
          const id = randomUUID();
          yield* sql`INSERT INTO ${table}
      (id,pool,generation,account,operation,phase,disconnect_actor)
      VALUES (${id},${token.pool},${token.generation},${account},'account.retire','disconnecting',${actor})`;
          return id;
        })
      );
    return Effect.gen(function* disconnect() {
      const id = yield* reserve(yield* work.pending);
      if (id === undefined) {
        return "disconnected" as const;
      }
      work.cut();
      const apply = Effect.gen(function* apply() {
        // The hold survives a timeout. Only a new administrator request
        // can complete it. No network operation runs under a database lock.
        yield* transaction(locked.pipe(Effect.map(({ count }) => count))).pipe(
          Effect.repeat({
            while: (count) => count > 0,
            schedule: Schedule.spaced(50),
          }),
          Effect.timeout(drain.drainMs)
        );
        yield* work.forget;
        if (stopping()) {
          return yield* blocked;
        }
        yield* work.clear;
        yield* transaction(
          Effect.gen(function* resolve() {
            const { sql, table, count } = yield* locked;
            if (count !== 0) {
              return yield* blocked;
            }
            // Only the exact disconnect can reconcile a previous writer.
            // Its late CAS still compares the old version, never this marker.
            const [intent] = yield* sql<{ disconnect_actor: string }>`
         UPDATE ${table} SET phase='disconnected',outcome='applied',resolved_at=clock_timestamp()
         WHERE pool=${token.pool} AND account=${account} AND id=${id}
         AND phase='disconnecting' AND outcome IS NULL RETURNING disconnect_actor`;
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
          })
        );
        return "disconnected" as const;
      });
      return yield* apply.pipe(
        Effect.orElseSucceed(() => "disconnecting" as const)
      );
    }).pipe(gate.withPermits(1));
  };
};
