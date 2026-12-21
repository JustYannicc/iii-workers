// A PostgreSQL writer lease. Only the task supervisor acquires it. Workers
// receive their own task id out of band and never borrow the winning id.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

export interface Generation {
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
    const rows = yield* sql<Row>`
      INSERT INTO pool_leases (pool, owner, generation, expires_at)
      VALUES (${pool}, ${owner}, 1, clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond')
      ON CONFLICT (pool) DO UPDATE SET
        owner = excluded.owner, generation = pool_leases.generation + 1,
        expires_at = clock_timestamp() + ${ttlMs}::bigint * interval '1 millisecond'
      WHERE pool_leases.expires_at <= clock_timestamp()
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
    const rows = yield* sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT pool, expires_at FROM pool_leases
        WHERE pool = ${token.pool} AND owner = ${token.owner}
          AND generation = ${token.generation}::bigint FOR UPDATE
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
        WHERE pool = ${pool} AND owner = ${owner} FOR SHARE
      )
      SELECT generation::text FROM held WHERE expires_at > clock_timestamp()`;
    return yield* tokenFrom(pool, owner, rows);
  });

/** Inside a transaction, hold the row against replacement through commit. */
export const check = (token: Generation) =>
  Effect.flatMap(lookup(token.pool, token.owner), (current) =>
    token.generation === current.generation ? Effect.void : lost
  );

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
    return yield* sql.withTransaction(
      check(token).pipe(
        Effect.andThen(effect),
        Effect.tap(() => check(token))
      )
    );
  });
