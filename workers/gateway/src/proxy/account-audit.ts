// A vault write cannot join a PostgreSQL transaction. Commit the intent
// first. Until its outcome is durable, the slot is unavailable to all callers.
import { randomUUID } from "node:crypto";

import {
  Cause,
  Context,
  Effect,
  ErrorReporter,
  Option,
  References,
  Schema,
} from "effect";
import { constUndefined } from "effect/Function";
import { SqlClient, SqlError } from "effect/sql";
import {
  initializeAdminAuditInTransaction,
  recordAdminAudit,
} from "events/admin";
import { CurrentInvocation } from "iii-effect";
import { fencedWith } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";
import {
  ask,
  both,
  named,
  nothing,
  question,
} from "iii-effect-adapters/questions";
import type { Named, Questions } from "iii-effect-adapters/questions";

import { snapshotPerStatement } from "../routing/drain.ts";
import { anyProvider } from "../routing/types.ts";
import type { Exclusion, RouterOptions } from "../routing/types.ts";
import { AccountBlocked } from "./account-blocked.ts";
import { AccountBusy } from "./account-busy.ts";
import { disconnectJournal, disconnectSchema } from "./account-disconnect.ts";
import {
  abandonUnsent,
  journalNamed,
  journalPlace,
  journalTable,
  lockSlot,
  reserveAndDrain,
} from "./account-drain.ts";
import type { Drain } from "./account-drain.ts";
import { checkGrant } from "./grant-check.ts";

export type VaultOperation =
  | "refresh"
  | "account.enroll"
  | "account.sign_in"
  | "account.retire";
export interface RefreshStep {
  readonly step: "claim" | "commit";
  readonly digest: string;
  readonly fingerprint?: ((id: string) => string) | undefined;
}

/** Filled with the journal row of the renewal that runs with it, both steps. */
export interface RenewalRowId {
  id: string | undefined;
}
export const RenewalRow = Context.Reference<RenewalRowId | undefined>(
  "gateway/RenewalRow",
  { defaultValue: constUndefined }
);

type Outcome = "applied" | "failed" | "uncertain";

const blocked = Effect.fail(new AccountBlocked());

// The lease check has already taken a snapshot. A later route lock must
// see any admission that committed while this transaction waited.
export const readCommitted = question(
  (sql) => sql`SELECT current_setting('transaction_isolation') AS level`,
  Schema.Struct({ level: Schema.String }),
  ([row]) => (row?.level === "read committed" ? Effect.void : blocked)
);
export const requireReadCommitted = ask(readCommitted);

type Journal = Effect.Success<ReturnType<typeof journalTable>>;
const prepareJournal = ({ table, regclass }: Journal) =>
  Effect.gen(function* migrateJournal() {
    const sql = yield* SqlClient.SqlClient;
    // Events holds its bootstrap lock until commit. An existing journal
    // needs no schema creation or index ownership by the producer.
    const [journal] = yield* sql<{ ready: boolean; routes: boolean }>`SELECT
      ${regclass} IS NOT NULL AS ready,
      pg_catalog.to_regclass('gateway_route_state') IS NOT NULL AS routes`;
    if (journal?.ready === true) {
      // A legacy unresolved write may already have reached the vault.
      const [column] = yield* sql<{ present: boolean }>`SELECT EXISTS(
      SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid=${regclass} AND attname='phase' AND NOT attisdropped
    ) AS present`;
      if (column?.present !== true) {
        yield* sql`ALTER TABLE ${table} ADD COLUMN claim_digest text, ADD COLUMN phase text NOT NULL DEFAULT 'pending'
        CHECK(phase IN ('draining','pending','claimed','abandoned')),
        DROP CONSTRAINT pool_account_audit_outcome_check,
        ADD CONSTRAINT pool_account_audit_outcome_check CHECK(outcome IN ('applied','failed','uncertain','denied','abandoned'))`;
      }
      return;
    }
    // Even without a Watch store, every managed router reads the journal
    // and marks its route state. A new pool shares the same journal, so
    // check every pool before creating it. Older unmarked routers can upgrade.
    if (journal?.routes !== false) {
      const [prior] = yield* sql<{ fresh: boolean }>`SELECT
        NOT pg_catalog.row_security_active('gateway_route_state')
        AND NOT EXISTS (SELECT 1 FROM gateway_route_state
          WHERE body::jsonb->>'keyId' LIKE 'grants:v1:%') AS fresh`;
      if (prior?.fresh !== true) {
        return yield* blocked;
      }
    }
    yield* sql`CREATE TABLE ${table} (
      id uuid PRIMARY KEY,
      pool text NOT NULL,
      generation bigint NOT NULL,
      account text NOT NULL,
      operation text NOT NULL CHECK (operation IN ('account.enroll','account.sign_in','account.retire','refresh')),
      started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      claim_digest text,
      phase text NOT NULL DEFAULT 'pending' CHECK(phase IN ('draining','pending','claimed','abandoned')),
      outcome text CHECK (outcome IN ('applied','failed','uncertain','denied','abandoned')),
      resolved_at timestamptz,
      reconciled_at timestamptz,
      CHECK ((outcome IS NULL) = (resolved_at IS NULL)),
      CHECK (reconciled_at IS NULL OR outcome IS NOT DISTINCT FROM 'uncertain')
    )`;
    yield* sql`CREATE UNIQUE INDEX pool_account_unresolved
      ON ${table}(pool, account)
      WHERE outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)`;
  });

const producer = ({ regclass }: Pick<Journal, "regclass">) =>
  question(
    (sql) => sql`SELECT
    has_column_privilege('events_admin_outbox','operation','INSERT')
    AND has_column_privilege('events_admin_outbox','outcome','INSERT')
    AND NOT row_security_active('events_admin_outbox')
    AND NOT pg_catalog.row_security_active(${regclass}) AS ready`,
    Schema.Struct({ ready: Schema.NullOr(Schema.Boolean) }),
    ([access]) => (access?.ready === true ? Effect.void : blocked)
  );
const checkProducer = (journal: Pick<Journal, "regclass">) =>
  ask(producer(journal));

const initialize = (token: Generation, managed: boolean) =>
  Effect.gen(function* recoverAccounts() {
    const sql = yield* SqlClient.SqlClient;
    yield* initializeAdminAuditInTransaction;
    // The router may not have initialized its state yet. Bootstrap beside the lease.
    const journal = yield* journalTable(managed ? "bootstrap" : "lease");
    yield* prepareJournal(journal);
    yield* disconnectSchema(journal);
    yield* checkProducer(journal);
    // Draining was never permitted to send. Only pending could have sent.
    yield* sql`UPDATE ${journal.table} SET phase='abandoned', outcome='abandoned', resolved_at=clock_timestamp()
      WHERE pool=${token.pool} AND generation < ${token.generation} AND outcome IS NULL AND phase='draining' AND claim_digest IS NULL`;
    // Quarantine first. After router recovery a managed writer can confirm
    // a tagged commit from the vault without replaying any work.
    const abandoned = yield* sql<{ operation: VaultOperation }>`
      UPDATE ${journal.table} SET outcome='uncertain', resolved_at=clock_timestamp(),
      phase=CASE WHEN claim_digest IS NOT NULL THEN 'claimed' ELSE phase END
      WHERE pool=${token.pool} AND generation < ${token.generation} AND outcome IS NULL AND phase <> 'disconnecting'
      RETURNING operation`;
    for (const { operation } of abandoned) {
      if (operation !== "refresh") {
        yield* recordAdminAudit({ operation, outcome: "uncertain" });
      }
    }
  });

/**
 * Feed the router's `grantExclusions` from unresolved journal rows: an intent
 * still open (outcome NULL) or an uncertain outcome nobody reconciled. Give it
 * the router's own options, so it reads that pool. The journal records no
 * provider, so each row excludes its account on every provider. An account
 * with nothing but an open renewal is marked `renewing`. It reads
 * inside the router's transaction, after the pool row lock, and reads the
 * journal by the schema of the route state that transaction locked. It
 * refuses when it cannot be sure that is the journal vaults write: no locked
 * route state its search path names, no journal beside it, a search path
 * that finds another journal, row security on it, and any isolation but
 * READ COMMITTED (PostgreSQL runs READ UNCOMMITTED as it), any of which
 * could hide a row. A refusal closes admission and sends; settlement goes on.
 */
export const journalExclusions = (options: Pick<RouterOptions, "pool">) =>
  ask(unresolvedAccounts(options));

/** The same as questions that travel behind the lock of the route state's row.
 * Keep them: they remember where the journal was. */
export const unresolvedAccounts = ({ pool }: Pick<RouterOptions, "pool">) =>
  named(
    // Find the journal beside the route state this transaction locked, once,
    // and read it by that schema: a table of the same name created in an
    // earlier search path schema after this check cannot stand in for it.
    // Refuse a search path that finds another journal, where a vault may be
    // writing, and a route state this transaction holds no row lock on.
    question(
      (sql) => sql`SELECT
      pg_catalog.current_setting('transaction_isolation') AS level,
      pg_catalog.quote_ident(n.nspname) AS schema,
      j.oid IS NOT NULL AND NOT pg_catalog.row_security_active(j.oid)
      AND j.oid = pg_catalog.to_regclass('pool_account_audit')
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
        AND l.locktype = 'relation' AND l.mode = 'RowShareLock'
        AND l.relation = r.oid) AS ready
      FROM pg_catalog.pg_class r
      JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
      LEFT JOIN pg_catalog.pg_class j
        ON j.relnamespace = n.oid AND j.relname = 'pool_account_audit'
        AND j.relkind IN ('r', 'p')
      WHERE r.oid = pg_catalog.to_regclass('gateway_route_state')`,
      Schema.Struct({
        level: Schema.String,
        ready: Schema.NullOr(Schema.Boolean),
        schema: Schema.String,
      }),
      ([journal]) =>
        journal?.ready === true && snapshotPerStatement(journal.level)
          ? Effect.succeed(journal.schema)
          : blocked
    ),
    // The name is PostgreSQL's own quoting of the schema it just found.
    (schema) =>
      question(
        (
          sql
        ) => sql`SELECT account, bool_and(operation='refresh' AND outcome IS NULL) AS renewing
      FROM ${sql.literal(schema)}.pool_account_audit
      WHERE pool=${pool}
      AND (phase IN ('disconnecting','disconnected') OR outcome IS NULL
        OR (outcome='uncertain' AND reconciled_at IS NULL))
      GROUP BY account`,
        Schema.Struct({
          account: Schema.String,
          renewing: Schema.NullOr(Schema.Boolean),
        }),
        (rows) =>
          Effect.succeed(
            rows.map(({ account, renewing }): Exclusion => ({
              provider: anyProvider,
              account,
              ...(renewing === true && { renewing }),
            }))
          )
      )
  );

/** Open outside an invocation on a private PgClient in a trusted schema.
 * Only an operator may reconcile an uncertain slot that lacks proof of commit.
 * Availability is a snapshot. Only perform reserves the slot for a write.
 */
export const accountAudit = (generation: Generation, drain?: Drain) =>
  Effect.gen(function* openAccountAudit() {
    const token = { ...generation };
    const sql = yield* SqlClient.SqlClient;
    // A PostgreSQL dialect can also send every query through the engine.
    if (sql.driver !== "pg") {
      return yield* blocked;
    }
    const asking = <Q, QE, A, E>(
      questions: Questions<Q, QE, SqlClient.SqlClient>,
      body: (answer: Q) => Effect.Effect<A, E, SqlClient.SqlClient>
    ) =>
      Effect.gen(function* durable() {
        // A nested savepoint would let the external write precede COMMIT.
        if (
          (yield* CurrentInvocation) !== undefined ||
          Option.isSome(yield* Effect.serviceOption(sql.transactionService))
        ) {
          return yield* blocked;
        }
        // Only retry a transaction PostgreSQL aborted for a serialization
        // conflict or deadlock. Reacquire the lease fence on each attempt.
        // The external swap is always outside this transaction.
        return yield* fencedWith(
          token,
          both(readCommitted, questions),
          (answer) =>
            answer.pipe(
              Effect.flatMap(([, asked]) => body(asked)),
              Effect.map((value) => ({ value }))
            )
        ).pipe(
          Effect.retry({
            times: 3,
            while: (error) =>
              SqlError.isSqlError(error) &&
              (error.reason._tag === "SerializationError" ||
                error.reason._tag === "DeadlockError"),
          })
        );
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql), privateSql);
    const transaction = <A, E>(
      body: Effect.Effect<A, E, SqlClient.SqlClient>
    ) => asking(nothing, () => body);
    const mode = drain ? "route" : "lease";
    yield* transaction(initialize(token, drain !== undefined));

    // An inventory asks this for every account at once.
    const openRows = (account: string) => (qualified: string) =>
      both(
        producer(journalNamed(sql, qualified)),
        question(
          (
            client
          ) => client`SELECT phase, outcome IS NULL AS open FROM ${client.literal(qualified)}
          WHERE pool=${token.pool} AND account=${account}
          AND (phase IN ('disconnecting','disconnected') OR outcome IS NULL
        OR (outcome='uncertain' AND reconciled_at IS NULL))`,
          Schema.Struct({ phase: Schema.String, open: Schema.Boolean }),
          (rows) => Effect.succeed(rows)
        )
      );
    const place: Named = { known: undefined };
    const access = (account: string) =>
      asking(
        named(journalPlace(mode), openRows(account), place),
        ([, rows]) => {
          const held = rows.filter((row) => row.phase !== "disconnected");
          if (held.length > 0) {
            // A sign-out, or a write nobody can vouch for, is final here. A
            // change still under way is not.
            return Effect.succeed(
              held.every((row) => row.open && row.phase !== "disconnecting")
                ? ("busy" as const)
                : ("blocked" as const)
            );
          }
          return Effect.succeed(
            rows.length ? ("disconnected" as const) : ("available" as const)
          );
        }
      );

    const isAvailable = (account: string) =>
      access(account).pipe(Effect.map((state) => state === "available"));
    const available = (account: string) =>
      access(account).pipe(
        Effect.flatMap(
          (
            state
          ): Effect.Effect<
            "disconnected" | undefined,
            AccountBlocked | AccountBusy
          > => {
            if (state === "blocked") {
              return blocked;
            }
            return state === "busy"
              ? Effect.fail(new AccountBusy())
              : Effect.succeed(
                  state === "disconnected"
                    ? ("disconnected" as const)
                    : undefined
                );
          }
        )
      );

    // The callback must check ownership at dispatch and keep SDK payload
    // tracing off. The database fence cannot cover an external operation.
    const perform = <E, R>(
      account: string,
      operation: VaultOperation,
      swap: Effect.Effect<"applied" | "failed" | "denied" | "abandoned", E, R>,
      refresh?: RefreshStep,
      disconnected?: AbortSignal,
      fromMarker = false
    ) =>
      Effect.gen(function* auditedReplacement() {
        // A journal without a drain accepts a refresh without steps; the
        // vault socket always sends one. Managed writers must identify both
        // halves of a rotation.
        if (
          operation === "refresh"
            ? drain !== undefined && refresh === undefined
            : refresh !== undefined
        ) {
          return yield* blocked;
        }
        const reserve = transaction(
          Effect.gen(function* reserveSlot() {
            const holds = drain ? yield* lockSlot(token, account, drain) : 0;
            // Check the path-resolved journal against the route state just locked.
            const journal = yield* journalTable(drain ? "reserve" : "lease");
            yield* checkProducer(journal);
            // Read after the route lock, before either consuming a claim
            // or creating an intent. The lock lasts through commit.
            yield* checkGrant(token.pool, account, drain);
            const [hold] = yield* sql`SELECT 1 FROM ${journal.table}
              WHERE pool=${token.pool} AND account=${account}
              AND (phase='disconnecting' OR (phase='disconnected' AND ${operation !== "account.sign_in" || !fromMarker}))`;
            if (hold) {
              return yield* blocked;
            }
            if (refresh?.step === "commit") {
              // The claim already excludes this slot. Consume it atomically
              // so two commits cannot both enter the external swap.
              // The digest only decides whether the second drain can be
              // skipped. A mismatch waits for idle before the swap.
              const [claim] = yield* sql<{
                id: string;
                phase: string;
              }>`UPDATE ${journal.table}
                SET phase=CASE WHEN claim_digest=${refresh.digest} AND ${holds}=0 THEN 'pending' ELSE 'draining' END
                WHERE pool=${token.pool} AND generation=${token.generation} AND account=${account}
                AND operation='refresh' AND phase='claimed' AND outcome IS NULL
                RETURNING id,phase`;
              if (!claim || (!drain && claim.phase === "draining")) {
                return yield* blocked;
              }
              if (refresh.fingerprint) {
                // Replace only the digest of this exact idle claim. Both
                // journal changes commit together before the external CAS.
                if (claim.phase !== "pending") {
                  return yield* blocked;
                }
                const saved = yield* sql`UPDATE ${journal.table}
                  SET claim_digest=${refresh.fingerprint(claim.id)}
                  WHERE id=${claim.id} AND claim_digest=${refresh.digest}
                  RETURNING id`;
                if (saved.length !== 1) {
                  return yield* blocked;
                }
              }
              return { id: claim.id, wait: claim.phase === "draining" };
            }
            const created = randomUUID();
            const rows = yield* sql`INSERT INTO ${journal.table}
            (id,pool,generation,account,operation,phase)
            VALUES (${created},${token.pool},${token.generation},${account},${operation},${drain ? "draining" : "pending"})
            ON CONFLICT (pool,account)
            WHERE outcome IS NULL OR (outcome='uncertain' AND reconciled_at IS NULL)
            DO NOTHING RETURNING id`;
            if (rows.length !== 1) {
              return yield* blocked;
            }
            return { id: created, wait: drain !== undefined };
          })
        );
        const id = yield* reserveAndDrain(
          token,
          account,
          reserve,
          drain,
          transaction,
          disconnected
        );
        const renewal = yield* RenewalRow;
        if (renewal) {
          renewal.id = id;
        }
        // A defect can contain the private payload too. An interruption
        // leaves the committed intent for the next generation to recover.
        const outcome: Outcome | "denied" | "abandoned" = yield* swap.pipe(
          Effect.withTracerEnabled(false),
          Effect.provideService(References.CurrentLoggers, new Set()),
          Effect.provideService(ErrorReporter.CurrentErrorReporters, new Set()),
          Effect.catchCause((cause) =>
            Cause.hasInterrupts(cause)
              ? Effect.interrupt
              : Effect.succeed("uncertain" as const)
          )
        );
        if (outcome === "abandoned") {
          yield* transaction(abandonUnsent(token, id, mode));
          return yield* blocked;
        }
        yield* transaction(
          Effect.gen(function* resolveIntent() {
            const journal = yield* journalTable(mode);
            if (refresh?.step === "claim" && outcome === "applied") {
              const held =
                yield* sql`UPDATE ${journal.table} SET phase='claimed',claim_digest=${refresh.digest}
              WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
              AND outcome IS NULL AND phase='pending' RETURNING id`;
              if (held.length !== 1) {
                return yield* blocked;
              }
              return;
            }
            const rows = yield* sql`UPDATE ${journal.table}
          SET outcome=CASE WHEN claim_digest IS NOT NULL AND ${outcome}::text <> 'applied' THEN 'uncertain' ELSE ${outcome} END,
              resolved_at=clock_timestamp(),
              claim_digest=CASE WHEN ${outcome === "uncertain" && refresh?.fingerprint !== undefined}
                THEN claim_digest ELSE NULL END
          WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
          AND outcome IS NULL AND phase='pending' RETURNING id`;
            if (rows.length !== 1) {
              return yield* blocked;
            }
            if (operation === "account.sign_in" && outcome === "applied") {
              yield* sql`UPDATE ${journal.table} SET phase='superseded'
                WHERE pool=${token.pool} AND account=${account} AND phase='disconnected'`;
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
    // A renewal nobody works on any more is as uncertain now as the next
    // writer would find it. Saying so at once raises the alarm at once. Only
    // its own row is closed, and the fingerprint of its commit stays.
    const forsake = (id: string) =>
      transaction(
        Effect.gen(function* closeRenewal() {
          const { table } = yield* journalTable(mode);
          yield* sql`UPDATE ${table} SET outcome='uncertain',resolved_at=clock_timestamp()
          WHERE id=${id} AND pool=${token.pool} AND generation=${token.generation}
          AND operation='refresh' AND outcome IS NULL
          AND (phase IN ('claimed','pending') OR claim_digest IS NOT NULL)`;
        })
      );
    const disconnect = disconnectJournal(
      token,
      drain,
      transaction,
      checkProducer
    );
    return { available, isAvailable, perform, forsake, disconnect };
  });

export type AccountAudit = Pick<
  Effect.Success<ReturnType<typeof accountAudit>>,
  "isAvailable" | "perform"
> & {
  readonly available: (
    account: string
  ) => Effect.Effect<undefined | "disconnected", unknown>;
  readonly forsake?: (id: string) => Effect.Effect<void, unknown>;
  readonly disconnect?: ReturnType<typeof disconnectJournal>;
};
