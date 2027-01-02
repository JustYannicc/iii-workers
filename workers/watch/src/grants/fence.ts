// Every write to a grant attempt runs in one short READ COMMITTED transaction fenced by the
// router's lease. Lock order everywhere: the lease row, then route state, then this store.
import { Effect, Option, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";
import { LeaseLost, fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { ask, question } from "iii-effect-adapters/questions";

/**
 * Grant coordination refused. The text is fixed: it never says which account, how many requests
 * or when. `reason` names the guard: `lease` (not this generation's, or a newer owner wrote),
 * `store` (attempt store refused), `routing` (route state refused), or a vault hold or read failure.
 */
export class GrantUnavailable extends Schema.TaggedError<GrantUnavailable>()(
  "GrantUnavailable",
  {
    reason: Schema.Literals([
      "lease",
      "store",
      "routing",
      "swap_open",
      "journal_unavailable",
    ]),
  }
) {}

export const refuse = (reason: GrantUnavailable["reason"]) =>
  Effect.fail(new GrantUnavailable({ reason }));

/** The router's lease token: its pool and generation, plus the owner that holds the lease. */
export type GrantLease = Generation;

// A savepoint inside a caller's transaction would keep the locks and snapshot of the caller.
// The lease check has already taken a snapshot, so only per-statement snapshots see a writer
// that committed while this transaction waited for a row lock.
export const readCommitted = question(
  (sql) =>
    sql`SELECT pg_catalog.current_setting('transaction_isolation') AS level`,
  Schema.Struct({ level: Schema.String }),
  ([row]) => (row?.level === "read committed" ? Effect.void : refuse("store"))
);

/**
 * Runs `body` in its own transaction between two lease checks, each holding the lease row, and
 * retries it a few times when PostgreSQL aborts it for a serialization conflict or deadlock.
 * Every failure but the body's own `GrantUnavailable` becomes one with fixed text.
 */
export const leased = <A, E>(
  lease: GrantLease,
  body: Effect.Effect<A, E, SqlClient.SqlClient>
) =>
  Effect.gen(function* fencedGrantWrite() {
    const sql = yield* SqlClient.SqlClient;
    if (
      sql.driver !== "pg" ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      return yield* refuse("store");
    }
    return yield* fenced(lease, Effect.andThen(ask(readCommitted), body)).pipe(
      Effect.retry({
        times: 3,
        while: (failure) =>
          SqlError.isSqlError(failure) &&
          (failure.reason._tag === "SerializationError" ||
            failure.reason._tag === "DeadlockError"),
      })
    );
  }).pipe(
    Effect.mapError((failure) =>
      failure instanceof GrantUnavailable
        ? failure
        : new GrantUnavailable({
            reason: failure instanceof LeaseLost ? "lease" : "store",
          })
    )
  );

/**
 * Finds this store beside the route state, as routers read it, and refuses when a search path
 * would resolve another table of the same name or row security could hide a row. `locked`
 * also requires that this transaction holds the route state's row lock already, which
 * `liveHolds` and the router's admission take before they read exclusions.
 * Returns PostgreSQL's own quoting of the schema.
 */
export const place = (mode: "locked" | "beside") =>
  question(
    (sql) => sql`SELECT
      pg_catalog.quote_ident(n.nspname) AS schema,
      g.oid IS NOT NULL AND g.oid = pg_catalog.to_regclass('watch_grant_attempts')
        AND NOT pg_catalog.row_security_active(g.oid)
        AND f.oid IS NOT NULL AND f.oid = pg_catalog.to_regclass('watch_grant_feed')
        AND NOT pg_catalog.row_security_active(f.oid) AS ready,
      EXISTS (SELECT 1 FROM pg_catalog.pg_locks l
        WHERE l.pid = pg_catalog.pg_backend_pid() AND l.granted
        AND l.locktype = 'relation' AND l.mode = 'RowShareLock'
        AND l.relation = r.oid) AS locked
      FROM pg_catalog.pg_class r
      JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
      LEFT JOIN pg_catalog.pg_class g
        ON g.relnamespace = n.oid AND g.relname = 'watch_grant_attempts'
        AND g.relkind IN ('r', 'p')
      LEFT JOIN pg_catalog.pg_class f
        ON f.relnamespace = n.oid AND f.relname = 'watch_grant_feed'
        AND f.relkind IN ('r', 'p')
      WHERE r.oid = pg_catalog.to_regclass('gateway_route_state')`,
    Schema.Struct({
      schema: Schema.String,
      ready: Schema.NullOr(Schema.Boolean),
      locked: Schema.NullOr(Schema.Boolean),
    }),
    ([row]) => {
      if (row?.ready !== true) {
        return refuse("store");
      }
      return mode === "locked" && row.locked !== true
        ? refuse("routing")
        : Effect.succeed(row.schema);
    }
  );
export const locate = (mode: "locked" | "beside") => ask(place(mode));

/** The lease row this transaction holds: it must be this generation's and unexpired. */
export const heldGeneration = ({
  pool,
  generation,
}: Pick<GrantLease, "pool" | "generation">) =>
  question(
    (sql) => sql`SELECT
      generation = ${generation}::bigint AND expires_at > pg_catalog.clock_timestamp() AS current
      FROM pool_leases WHERE pool = ${pool} FOR KEY SHARE`,
    Schema.Struct({ current: Schema.Boolean }),
    ([row]) => (row?.current === true ? Effect.void : refuse("lease"))
  );
export const requireGeneration = (
  lease: Pick<GrantLease, "pool" | "generation">
) => ask(heldGeneration(lease));
