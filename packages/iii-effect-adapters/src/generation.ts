// A PostgreSQL writer lease. Only the task supervisor acquires it. Workers
// receive their own task id out of band and never borrow the winning id.
//
// Who locks the row, and how:
// - Work under the lease holds it FOR KEY SHARE until its transaction ends.
// - A renewal takes it FOR NO KEY UPDATE. The two do not exclude each other: a
//   renewal changes neither owner nor generation, so it takes the lease from nobody.
//   With FOR SHARE it had to wait until no work was left, and PostgreSQL lets new
//   work in meanwhile, so five bookings at once could keep it waiting for good.
// - Whatever ends or replaces a lease takes it FOR UPDATE and waits for all work
//   that holds it. That must stay so for a second reason: FOR KEY SHARE is content
//   with the version of the row its statement saw if only its other columns have
//   changed since. FOR UPDATE marks the change as one it must not overlook, or old
//   work could pass its check on a lease that has a new owner.
import { Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

// Local only. Object spreads used by the journal and outbox retain the guard.
// Serialized tokens carry identity alone and never authorize an external act.
const local = Symbol("lease confirmation");
interface Confirmation {
  readonly completedPauses?: () => number;
  readonly fresh: () => boolean;
  readonly wait: Effect.Effect<boolean>;
  readonly fault: Effect.Effect<void>;
}
type Transaction = SqlClient.TransactionConnection.Service;

export interface Generation {
  readonly [local]?: Confirmation & {
    readonly held: WeakMap<object, Transaction>;
  };
  readonly pool: string;
  readonly owner: string;
  readonly generation: number;
}

export class LeaseLost extends Schema.TaggedError<LeaseLost>()(
  "LeaseLost",
  {}
) {}

const lost = Effect.fail(new LeaseLost());

// In the same READ COMMITTED transaction as the DDL, lock the hash of
// the group's first table until commit. Setup and workers use the same
// key even if only an index is missing. Run IF NOT EXISTS in a separate
// statement so a waiter sees the winner's commit. No lock on a complete
// schema. Check the creation namespace, not a later search_path entry.
export const lockCreation = (first: string, ...rest: string[]) =>
  Effect.gen(function* lockMissingRelations() {
    const sql = yield* SqlClient.SqlClient;
    const names = [first, ...rest];
    yield* sql`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(${first}))
      WHERE (SELECT count(*) FROM pg_catalog.pg_class
        JOIN pg_catalog.pg_namespace n ON n.oid = relnamespace
        WHERE n.nspname = pg_catalog.current_schema()
          AND relname IN ${sql.in(names)}) < ${names.length}`;
  });

export const createLeaseTable = Effect.gen(function* createLeaseTable() {
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    lockCreation("pool_leases").pipe(
      Effect.andThen(sql`CREATE TABLE IF NOT EXISTS pool_leases (
    pool text PRIMARY KEY CHECK (length(pool) > 0),
    owner text NOT NULL CHECK (length(owner) > 0),
    generation bigint NOT NULL CHECK (generation BETWEEN 1 AND 9007199254740991),
    expires_at timestamptz NOT NULL
  )`)
    )
  );
});

const validTtl = (ttl: number) =>
  Number.isSafeInteger(ttl) && ttl > 0 && ttl <= 2_147_483_647;

interface Row {
  readonly generation: string;
}

// Cast to text at the wire boundary. Drivers differ in how they encode int8.
const tokenFrom = (pool: string, owner: string, rows: readonly Row[]) => {
  const generation = Number(rows[0]?.generation);
  return rows.length === 1 && Number.isSafeInteger(generation) && generation > 0
    ? Effect.succeed(Object.freeze({ generation, owner, pool }))
    : lost;
};

export const acquire = (pool: string, owner: string, ttlMs: number) =>
  Effect.gen(function* takeLease() {
    if (!(validTtl(ttlMs) && pool.trim() && owner.trim())) {
      return yield* lost;
    }
    const sql = yield* SqlClient.SqlClient;
    // The lock of ON CONFLICT alone would not wait for work of the expired lease.
    // Counting its rows makes PostgreSQL run the query that takes the lock. If that
    // found no row, a lease that came since is left alone: its work is not waited for.
    const rows = yield* sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT pool FROM pool_leases WHERE pool = ${pool} FOR UPDATE
      )
      INSERT INTO pool_leases (pool, owner, generation, expires_at)
      SELECT ${pool}, ${owner}, 1, clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond'
      WHERE (SELECT count(*) FROM held) >= 0
      ON CONFLICT (pool) DO UPDATE SET
        owner = excluded.owner, generation = pool_leases.generation + 1,
        expires_at = clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond'
      WHERE pool_leases.expires_at <= clock_timestamp() AND EXISTS (SELECT FROM held)
      RETURNING generation::text`;
    return yield* tokenFrom(pool, owner, rows);
  });

/** Replace only the expected expired lease. Never fall back to acquire on failure. */
export const takeOver = (previous: Generation, owner: string, ttlMs: number) =>
  Effect.gen(function* replaceLease() {
    const { pool, generation } = previous;
    if (
      !validTtl(ttlMs) ||
      !pool.trim() ||
      !previous.owner.trim() ||
      !owner.trim() ||
      owner === previous.owner ||
      !Number.isSafeInteger(generation) ||
      generation < 1 ||
      generation >= Number.MAX_SAFE_INTEGER
    ) {
      return yield* lost;
    }
    const sql = yield* SqlClient.SqlClient;
    // A renewal can commit while we wait. Lock the predecessor first and
    // check its current expiry, even if an earlier probe saw it expire.
    const rows = yield* sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT pool, expires_at FROM pool_leases
        WHERE pool = ${pool} AND owner = ${previous.owner}
          AND generation = ${generation}::bigint FOR UPDATE
      )
      UPDATE pool_leases AS lease
      SET owner = ${owner}, generation = lease.generation + 1,
        expires_at = clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond'
      FROM held WHERE lease.pool = held.pool AND held.expires_at <= clock_timestamp()
      RETURNING lease.generation::text`;
    const token = yield* tokenFrom(pool, owner, rows);
    return token.generation === generation + 1 ? token : yield* lost;
  });

// Check time *after* acquiring the lock. A heartbeat blocked behind a
// transaction must not resurrect an expired lease when that transaction ends.
const extend = (token: Generation, ttlMs: number) =>
  Effect.gen(function* updateExpiry() {
    const sql = yield* SqlClient.SqlClient;
    // Without any time left this is the end of the lease, no renewal.
    const lock = ttlMs > 0 ? sql`FOR NO KEY UPDATE` : sql`FOR UPDATE`;
    const rows = yield* sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT pool, expires_at FROM pool_leases
        WHERE pool = ${token.pool} AND owner = ${token.owner}
          AND generation = ${token.generation}::bigint ${lock}
      )
      UPDATE pool_leases AS lease
      SET expires_at = clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond'
      FROM held WHERE lease.pool = held.pool AND held.expires_at > clock_timestamp()
      RETURNING lease.generation::text`;
    if (rows.length !== 1) {
      return yield* lost;
    }
  });

export const renew = (token: Generation, ttlMs: number) =>
  validTtl(ttlMs) ? extend(token, ttlMs) : lost;

// Never delete a lease. Even an orderly restart needs a new generation.
export const release = (token: Generation) => extend(token, 0);

export const lookup = (pool: string, owner: string) =>
  Effect.gen(function* readOwner() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT generation, expires_at FROM pool_leases
        WHERE pool = ${pool} AND owner = ${owner} FOR KEY SHARE
      )
      SELECT generation::text FROM held WHERE expires_at > clock_timestamp()`;
    return yield* tokenFrom(pool, owner, rows);
  });

export const withConfirmation = (
  token: Generation,
  guard: Confirmation
): Generation =>
  Object.freeze({
    ...token,
    [local]: { ...guard, held: new WeakMap<object, Transaction>() },
  });

export const current = (token: Generation) => token[local]?.fresh() ?? true;

export const completedPauses = (token: Generation) =>
  token[local]?.completedPauses?.();

const databaseCheck = (token: Generation) =>
  Effect.flatMap(lookup(token.pool, token.owner), (lease) =>
    token.generation === lease.generation ? Effect.void : lost
  );

// Never wait for a renewal while holding the row. The heartbeat does not need it
// alone, but a successor does. A started transaction and its savepoints finish under
// PostgreSQL's entry and exit checks. A new transaction must wait outside
// the lock, including when suspension begins during the first lookup.
export const check = (token: Generation) => {
  const guard = token[local];
  const verify = databaseCheck(token);
  if (!guard) {
    return verify;
  }
  const inspect = verify.pipe(
    Effect.tapError((failure) =>
      failure instanceof LeaseLost ? guard.fault : Effect.void
    )
  );
  return Effect.gen(function* checkWriter() {
    const sql = yield* SqlClient.SqlClient;
    const active = yield* Effect.serviceOption(sql.transactionService);
    if (Option.isNone(active)) {
      if (!guard.fresh()) {
        return yield* lost;
      }
      yield* inspect;
      // The statement released its lock. A positive answer that arrived
      // during suspension cannot authorize a continuation on its own.
      if (!guard.fresh() && !(yield* guard.wait)) {
        return yield* lost;
      }
      return guard.fresh() ? undefined : yield* lost;
    }
    const level = active.value;
    const previous = guard.held.get(level[0]);
    if (
      previous === level ||
      (level[1] > 0 &&
        previous &&
        (yield* Effect.isSuccess(
          SqlClient.activeTransactionConnection(previous)
        )))
    ) {
      return yield* inspect;
    }
    // Roll back only this read to drop a newly acquired lock on a late
    // answer. No business statement has run, so no business write repeats.
    const paused = "waiting_for_renewal" as const;
    const enter = sql.withTransaction(
      inspect.pipe(
        Effect.andThen(() =>
          guard.fresh() ? Effect.void : Effect.fail(paused)
        )
      )
    );
    while (yield* guard.wait) {
      const result = yield* Effect.result(enter);
      if (result._tag === "Success") {
        guard.held.set(level[0], level);
        return;
      }
      if (result.failure !== paused) {
        return yield* Effect.fail(result.failure);
      }
    }
    return yield* lost;
  });
};

/**
 * Refuse unless this generation holds the lease for at least `ms` more on
 * the database's clock. For an act outside the database that must finish
 * before a successor could take over, such as a call with a timeout.
 * `release` ends the lease at once, so keep such an act inside the pool
 * runtime's `run`, which a planned drain waits for before releasing.
 */
export const heldFor = (token: Generation, ms: number) =>
  Effect.gen(function* readRemaining() {
    if (!Number.isSafeInteger(ms) || ms < 0) {
      return yield* lost;
    }
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<Row>`
      SELECT generation::text FROM pool_leases
      WHERE pool = ${token.pool} AND owner = ${token.owner}
        AND generation = ${token.generation}::bigint
        AND expires_at > clock_timestamp() + ${ms}::bigint * interval '1 millisecond'`;
    if (rows.length !== 1) {
      return yield* lost;
    }
  });

/** A short database-only transaction. Never retry an external act in here. */
export const fenced = <A, E, R>(
  token: Generation,
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* guardTransaction() {
    const sql = yield* SqlClient.SqlClient;
    const guard = token[local];
    if (
      guard &&
      Option.isNone(yield* Effect.serviceOption(sql.transactionService)) &&
      !(yield* guard.wait)
    ) {
      return yield* lost;
    }
    return yield* sql.withTransaction(
      check(token).pipe(
        Effect.andThen(effect),
        Effect.tap(() => check(token))
      )
    );
  });
