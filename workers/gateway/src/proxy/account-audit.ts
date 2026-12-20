// A vault write cannot join a PostgreSQL transaction. Commit the intent
// first. Until its outcome is durable, the slot is unavailable to all callers.
import { randomUUID } from "node:crypto";

import {
  Cause,
  Effect,
  ErrorReporter,
  Option,
  References,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import {
  initializeAdminAuditInTransaction,
  recordAdminAudit,
} from "events/admin";
import { CurrentInvocation } from "iii-effect";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import type { RouterOptions, Slot } from "../routing/types.ts";

export type VaultOperation =
  | "refresh"
  | "account.enroll"
  | "account.sign_in"
  | "account.retire";
type Outcome = "applied" | "failed" | "uncertain";

class AccountBlocked extends Schema.TaggedError<AccountBlocked>()(
  "AccountBlocked",
  {}
) {}

const blocked = Effect.fail(new AccountBlocked());

const prepareJournal = Effect.gen(function* prepareJournal() {
  const sql = yield* SqlClient.SqlClient;
  // Events holds its bootstrap lock until commit. An existing journal
  // needs no schema creation or index ownership by the producer.
  const [journal] = yield* sql<{ ready: boolean }>`SELECT
      to_regclass('pool_account_audit') IS NOT NULL AS ready`;
  if (journal?.ready === true) {
    return;
  }
  yield* sql`CREATE TABLE pool_account_audit (
      id uuid PRIMARY KEY,
      pool text NOT NULL,
      generation bigint NOT NULL,
      account text NOT NULL,
      operation text NOT NULL CHECK (operation IN ('account.enroll','account.sign_in','account.retire','refresh')),
      started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      outcome text CHECK (outcome IN ('applied','failed','uncertain','denied')),
      resolved_at timestamptz,
      reconciled_at timestamptz,
      CHECK ((outcome IS NULL) = (resolved_at IS NULL)),
      CHECK (reconciled_at IS NULL OR outcome IS NOT DISTINCT FROM 'uncertain')
    )`;
  yield* sql`CREATE UNIQUE INDEX pool_account_unresolved
      ON pool_account_audit(pool, account)
      WHERE outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)`;
});

const checkProducer = Effect.gen(function* checkProducer() {
  const sql = yield* SqlClient.SqlClient;
  const [access] = yield* sql<{ ready: boolean }>`SELECT
    has_column_privilege('events_admin_outbox','operation','INSERT')
    AND has_column_privilege('events_admin_outbox','outcome','INSERT')
    AND NOT row_security_active('events_admin_outbox')
    AND NOT row_security_active('pool_account_audit') AS ready`;
  if (access?.ready !== true) {
    return yield* blocked;
  }
});

const initialize = (token: Generation) =>
  Effect.gen(function* recoverAccounts() {
    const sql = yield* SqlClient.SqlClient;
    yield* initializeAdminAuditInTransaction;
    yield* prepareJournal;
    yield* checkProducer;
    // Never take over live work. A new generation can only quarantine the
    // previous owner's pending operation, even if the vault now looks empty.
    const abandoned = yield* sql<{ operation: VaultOperation }>`
      UPDATE pool_account_audit SET outcome='uncertain', resolved_at=clock_timestamp()
      WHERE pool=${token.pool} AND generation < ${token.generation} AND outcome IS NULL
      RETURNING operation`;
    for (const { operation } of abandoned) {
      if (operation !== "refresh") {
        yield* recordAdminAudit({ operation, outcome: "uncertain" });
      }
    }
  });

/** Every configured slot whose account has an unresolved journal row. */
export const unresolvedSlots = (
  accounts: readonly string[],
  slots: readonly Slot[]
) => {
  const held = new Set(accounts);
  return slots.filter(({ account }) => held.has(account));
};

/**
 * Feed the router's `grantExclusions` from unresolved journal rows: an intent
 * still open (outcome NULL) or an uncertain outcome nobody reconciled. Give it
 * the router's own `pool` and `generation`; a token for anything else refuses
 * instead of reading another pool's rows. The journal has no
 * provider, so a row excludes its account on every configured provider. It is
 * a read inside the router's own transaction, after the pool row lock. A
 * missing journal fails, which closes admission and sends.
 */
export const journalExclusions = (
  token: Generation,
  slots: readonly Slot[],
  router: Pick<RouterOptions, "pool" | "generation">
) =>
  Effect.gen(function* readUnresolved() {
    // A mismatched pool would read no rows and exclude nothing.
    if (token.pool !== router.pool || token.generation !== router.generation) {
      return yield* blocked;
    }
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{
      account: string;
    }>`SELECT account FROM pool_account_audit
      WHERE pool=${token.pool}
      AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`;
    return unresolvedSlots(
      rows.map(({ account }) => account),
      slots
    );
  });

/** Open outside an invocation on a private PgClient in a trusted schema.
 * Only an operator may reconcile an uncertain slot after stopping old writers.
 * Availability is a snapshot. Only perform reserves the slot for a write.
 */
export const accountAudit = (generation: Generation) =>
  Effect.gen(function* openAccountAudit() {
    const token = { ...generation };
    const sql = yield* SqlClient.SqlClient;
    // A PostgreSQL dialect can also send every query through the engine.
    if (sql.driver !== "pg") {
      return yield* blocked;
    }
    const transaction = <A, E>(
      body: Effect.Effect<A, E, SqlClient.SqlClient>
    ) =>
      Effect.gen(function* durable() {
        // A nested savepoint would let the external write precede COMMIT.
        if (
          (yield* CurrentInvocation) !== undefined ||
          Option.isSome(yield* Effect.serviceOption(sql.transactionService))
        ) {
          return yield* blocked;
        }
        return yield* fenced(token, body);
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql), privateSql);
    yield* transaction(initialize(token));

    const isAvailable = (account: string) =>
      transaction(
        Effect.gen(function* checkAccount() {
          yield* checkProducer;
          const rows = yield* sql`SELECT 1 FROM pool_account_audit
          WHERE pool=${token.pool} AND account=${account}
          AND (outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL))`;
          return rows.length === 0;
        })
      );

    const available = (account: string) =>
      isAvailable(account).pipe(
        Effect.flatMap((ok) => (ok ? Effect.void : blocked))
      );

    // The callback must check ownership at dispatch and keep SDK payload
    // tracing off. The database fence cannot cover an external operation.
    const perform = <E, R>(
      account: string,
      operation: VaultOperation,
      swap: Effect.Effect<"applied" | "failed" | "denied", E, R>
    ) =>
      Effect.gen(function* auditedReplacement() {
        const id = randomUUID();
        yield* transaction(
          Effect.gen(function* reserveSlot() {
            yield* checkProducer;
            const rows = yield* sql`INSERT INTO pool_account_audit
            (id,pool,generation,account,operation)
            VALUES (${id},${token.pool},${token.generation},${account},${operation})
            ON CONFLICT (pool,account)
            WHERE outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)
            DO NOTHING RETURNING id`;
            if (rows.length !== 1) {
              return yield* blocked;
            }
          })
        );
        // A defect can contain the private payload too. An interruption
        // leaves the committed intent for the next generation to recover.
        const outcome: Outcome | "denied" = yield* swap.pipe(
          Effect.withTracerEnabled(false),
          Effect.provideService(References.CurrentLoggers, new Set()),
          Effect.provideService(ErrorReporter.CurrentErrorReporters, new Set()),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.succeed("uncertain" as const)
          )
        );
        yield* transaction(
          Effect.gen(function* resolveIntent() {
            const rows = yield* sql`UPDATE pool_account_audit
          SET outcome=${outcome}, resolved_at=clock_timestamp()
          WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
          AND outcome IS NULL RETURNING id`;
            if (rows.length !== 1) {
              return yield* blocked;
            }
            if (operation !== "refresh" && outcome !== "denied") {
              yield* recordAdminAudit({ operation, outcome });
            }
          })
        );
        if (outcome !== "applied") {
          return yield* blocked;
        }
      });
    return { available, isAvailable, perform };
  });

export type AccountAudit = Effect.Success<ReturnType<typeof accountAudit>>;
