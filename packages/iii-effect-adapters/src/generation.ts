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
import { Cause, Effect, Exit, Option, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import type { LastWrite } from "./last-write.ts";
import { ask, both, nothing, question, unread } from "./questions.ts";
import type { Answers, Questions } from "./questions.ts";

// Local only. Object spreads used by the journal and outbox retain the guard.
// Serialized tokens carry identity alone and never authorize an external act.
const local = Symbol("lease confirmation");
interface Confirmation {
  readonly completedPauses?: () => number;
  readonly fresh: () => boolean;
  readonly wait: Effect.Effect<boolean>;
  readonly fault: Effect.Effect<void>;
  /** Asks the heartbeat to renew now, which also finds out that the lease is lost. */
  readonly renewSoon?: () => void;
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
const tokenFrom = (
  pool: string,
  owner: string,
  rows: readonly Row[]
): Effect.Effect<Generation, LeaseLost> => {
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

const ownerRow = (sql: SqlClient.SqlClient, pool: string, owner: string) =>
  sql<Row>`
      WITH held AS MATERIALIZED (
        SELECT generation, expires_at FROM pool_leases
        WHERE pool = ${pool} AND owner = ${owner} FOR KEY SHARE
      )
      SELECT generation::text FROM held WHERE expires_at > clock_timestamp()`;

export const lookup = (pool: string, owner: string) =>
  Effect.gen(function* readOwner() {
    const sql = yield* SqlClient.SqlClient;
    return yield* tokenFrom(pool, owner, yield* ownerRow(sql, pool, owner));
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

// Tells the writer once the lease is lost.
const inspectOwner = (token: Generation) =>
  databaseCheck(token).pipe(
    Effect.tapError((failure) =>
      failure instanceof LeaseLost
        ? (token[local]?.fault ?? Effect.void)
        : Effect.void
    )
  );

// Never wait for a renewal while holding the row. The heartbeat does not need it
// alone, but a successor does. A started transaction and its savepoints finish under
// PostgreSQL's entry and exit checks. A new transaction must wait outside
// the lock, including when suspension begins during the first lookup.
export const check = (token: Generation) => {
  const guard = token[local];
  const inspect = inspectOwner(token);
  if (!guard) {
    return inspect;
  }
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

// The first answer came during a pause. Nothing was written. The transaction is
// rolled back, which drops its locks, and begins anew once the proof is fresh.
// Known by this one object: to anybody else it is a lease that could not be confirmed.
const late = new LeaseLost();

// A transaction that has passed its first check, and will not reach COMMIT without the
// last one. The key is the one transaction, never its connection, which serves others
// next.
interface Bound {
  readonly token: Generation;
  readonly joined: LastWrite<unknown>[];
  /** Work without a savepoint of its own failed, and may have left half of it. */
  broken: boolean;
}
const bound = new WeakMap<Transaction, Bound>();

const boundTo = (token: Generation) =>
  Effect.gen(function* findBound() {
    const sql = yield* SqlClient.SqlClient;
    const active = yield* Effect.serviceOption(sql.transactionService);
    const found = Option.isSome(active) ? bound.get(active.value) : undefined;
    return found?.token.pool === token.pool &&
      found.token.owner === token.owner &&
      found.token.generation === token.generation
      ? found
      : undefined;
  });

const halfDone = () =>
  new SqlError.SqlError({
    reason: new SqlError.UnknownError({
      cause: undefined,
      message: "Work in this transaction failed, so it cannot be saved",
      operation: "commit",
    }),
  });

const sqlState = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.String.check(Schema.isPattern(/^[0-9A-Z]{5}$/u)),
  })
);
const kinds = {
  AuthenticationError: SqlError.AuthenticationError,
  AuthorizationError: SqlError.AuthorizationError,
  ConnectionError: SqlError.ConnectionError,
  ConstraintError: SqlError.ConstraintError,
  DeadlockError: SqlError.DeadlockError,
  LockTimeoutError: SqlError.LockTimeoutError,
  SerializationError: SqlError.SerializationError,
  SqlSyntaxError: SqlError.SqlSyntaxError,
  StatementTimeoutError: SqlError.StatementTimeoutError,
  UnknownError: SqlError.UnknownError,
} as const;

// PostgreSQL's own words can quote a value of the writes it refused. The kind of error,
// its code and the operation stay: callers decide by them whether to try again.
const wordless = ({ reason }: SqlError.SqlError) => {
  const fixed = {
    cause: Option.getOrUndefined(sqlState(reason.cause)),
    message: "The last statements of a transaction were refused",
    operation: reason.operation ?? "query",
  };
  return new SqlError.SqlError({
    reason:
      reason._tag === "UniqueViolation"
        ? new SqlError.UniqueViolation({ ...fixed, constraint: "" })
        : new kinds[reason._tag](fixed),
  });
};

/** What a transaction ends with. */
export interface Ending<A, E = never> {
  readonly value: A;
  /** Its last writes. They go out with the last check, which comes behind them, and
   * their rows are judged before COMMIT. */
  readonly last?: readonly LastWrite<E>[];
}

const firstRefusal = <E>(
  writes: readonly LastWrite<E>[],
  answers: Answers
): { readonly because: E | SqlError.SqlError } | undefined => {
  for (const [index, { refusal }] of writes.entries()) {
    const because = refusal(answers[index]);
    if (because !== undefined) {
      return { because };
    }
  }
  return undefined;
};

/**
 * What a caller hears of a transaction under the lease. It only hears: nobody can catch
 * a failure in there, run the work twice, or write behind the last check.
 */
interface Listener<A> {
  /** Before each try, and before the wait for one. */
  readonly starting?: () => void;
  /** BEGIN went through. */
  readonly begun?: () => void;
  /** This try failed and is about to be rolled back. */
  readonly failed?: (
    cause: Cause.Cause<unknown>
  ) => Effect.Effect<void, never, SqlClient.SqlClient>;
  /** The last thing before COMMIT. */
  readonly pending?: (value: A) => void;
  /** Once PostgreSQL has confirmed the COMMIT. */
  readonly committed?: (value: A) => void;
  /**
   * The caller promises that the body does one thing after the other. Only then may
   * `within` join it: beside another fiber's savepoint its work would go back with
   * that one. Nothing here can check that.
   */
  readonly sequential?: boolean;
}

// Everything between BEGIN and COMMIT.
const leased = <Q, QE, QR, A, E, R, E2 = never>(
  token: Generation,
  questions: Questions<Q, QE, QR>,
  body: (
    answer: Effect.Effect<Q, QE, QR>
  ) => Effect.Effect<Ending<A, E2>, E, R>,
  sequential: boolean
) =>
  Effect.gen(function* holdLease() {
    const sql = yield* SqlClient.SqlClient;
    const active = yield* Effect.serviceOption(sql.transactionService);
    if (Option.isNone(active)) {
      return yield* lost;
    }
    const level = active.value;
    if (level[1] > 0) {
      // A savepoint of somebody else's transaction checks before and after.
      yield* check(token);
      const { last = [], value } = yield* body(yield* ask(unread(questions)));
      const answers = yield* sql.batch(
        last.map((write) => write.statement(sql))
      );
      const refused = firstRefusal(last, answers);
      if (refused) {
        return yield* Effect.fail(refused.because);
      }
      yield* check(token);
      return value;
    }
    const guard = token[local];
    const judge = (rows: readonly { readonly generation: string }[]) =>
      tokenFrom(token.pool, token.owner, rows).pipe(
        Effect.flatMap(({ generation }) =>
          generation === token.generation ? Effect.void : lost
        ),
        Effect.tapError(() => guard?.fault ?? Effect.void)
      );
    const held = question(
      () => ownerRow(sql, token.pool, token.owner),
      Schema.Struct({ generation: Schema.String }),
      judge
    );
    const [, answer] = yield* ask(both(held, unread(questions)));
    if (guard) {
      if (!guard.fresh()) {
        return yield* Effect.fail(late);
      }
      guard.held.set(level[0], level);
    }
    const binding: Bound = { token, joined: [], broken: false };
    if (sequential) {
      bound.set(level, binding);
    }
    const { last = [], value } = yield* body(answer).pipe(
      Effect.ensuring(Effect.sync(() => bound.delete(level)))
    );
    // Somebody caught the failure. Its first writes must not be saved all the same.
    if (binding.broken) {
      return yield* Effect.fail(halfDone());
    }
    // The check is the last statement. Every answer is read before COMMIT, and the
    // check's own in any case: a lost lease has to be told, even where the caller hears
    // of something else first.
    const verdict = held(sql);
    const answers = yield* sql
      .batch([
        ...binding.joined.map((write) => write.statement(sql)),
        ...last.map((write) => write.statement(sql)),
        ...verdict.statements,
      ])
      .pipe(Effect.mapError(wordless));
    const own = answers.slice(binding.joined.length);
    const stillHeld = verdict.answer(answers.slice(-1));
    // In the order they went out: what joined, and then the caller's own.
    const half = firstRefusal(binding.joined, answers);
    const refused = half ? undefined : firstRefusal(last, own);
    if (half || refused) {
      yield* Effect.ignoreCause(stillHeld);
      return yield* Effect.fail(refused ? refused.because : halfDone());
    }
    yield* stillHeld;
    return value;
  });

const isLate = (cause: Cause.Cause<unknown>) =>
  cause.reasons.length > 0 &&
  cause.reasons.every(
    (reason) => Cause.isFailReason(reason) && reason.error === late
  );

// A failed statement, or a defect of the driver. Without a connection there is nobody
// to ask, and the renewals notice that by themselves.
const mayHideLoss = (cause: Cause.Cause<unknown>) => {
  const found = cause.reasons.flatMap((reason) => {
    if (Cause.isFailReason(reason)) {
      return SqlError.isSqlError(reason.error) ? [reason.error] : [];
    }
    return Cause.isDieReason(reason) ? [reason.defect] : [];
  });
  return (
    found.length > 0 &&
    !found.some(
      (error) =>
        SqlError.isSqlError(error) && error.reason._tag === "ConnectionError"
    )
  );
};

/**
 * A transaction under the lease, from BEGIN to COMMIT. Its first packet locks the lease
 * and then asks `questions`, which may lock but never write: until its answer was read
 * nobody knows whether this generation may. Its last packet makes the last writes and
 * then checks the lease, and COMMIT waits for every answer. In between the locked row
 * lets nobody take over, and a lease that runs out cannot be renewed, so the last check
 * refuses whatever a check in between would have.
 *
 * An answer that comes during a pause ends the try. It waits for the proof with no
 * transaction open and begins anew. Inside another transaction it is a savepoint that
 * checks as `check` does, before and after.
 */
export const leaseTransaction = <Q, QE, QR, A, E, R, E2 = never>(
  token: Generation,
  questions: Questions<Q, QE, QR>,
  body: (
    answer: Effect.Effect<Q, QE, QR>
  ) => Effect.Effect<Ending<A, E2>, E, R>,
  listener: Listener<A> = {}
) =>
  Effect.gen(function* beginFresh() {
    const sql = yield* SqlClient.SqlClient;
    const guard = token[local];
    const { begun, committed, failed, pending, sequential, starting } =
      listener;
    const attempt = sql.withTransaction(
      Effect.gen(function* holdAndTell() {
        begun?.();
        const value = yield* leased(
          token,
          questions,
          body,
          sequential === true
        ).pipe(Effect.onError((cause) => failed?.(cause) ?? Effect.void));
        if (committed) {
          yield* sql.afterCommit(
            Effect.sync(() => {
              committed(value);
            })
          );
        }
        pending?.(value);
        return value;
      })
    );
    starting?.();
    // Without a proof to wait for, or inside a transaction, nothing is late.
    if (
      !guard ||
      Option.isSome(yield* Effect.serviceOption(sql.transactionService))
    ) {
      return yield* attempt;
    }
    while (yield* guard.wait) {
      const exit = yield* attempt.pipe(
        // Somebody left, perhaps before a check's answer came. The heartbeat asks for
        // itself, on its own connection and with its own deadline, so nothing is left
        // behind here that could outlive the writer or hold up its end.
        Effect.onInterrupt(() => Effect.sync(() => guard.renewSoon?.())),
        Effect.exit
      );
      if (Exit.isSuccess(exit)) {
        return exit.value;
      }
      const { cause } = exit;
      if (!isLate(cause)) {
        // PostgreSQL refused a statement beside a check, so the check's own answer is
        // lost. Who has no lease any more has to hear of it all the same.
        if (mayHideLoss(cause)) {
          yield* Effect.ignoreCause(inspectOwner(token));
        }
        return yield* Effect.failCause(cause);
      }
      starting?.();
    }
    return yield* lost;
  });

/** A short database-only transaction. Never retry an external act in here. */
export const fenced = <A, E, R>(
  token: Generation,
  effect: Effect.Effect<A, E, R>
) =>
  fencedWith(token, nothing, () =>
    effect.pipe(Effect.map((value) => ({ value })))
  );

/** `fenced`, with questions that go out with the first check. */
export const fencedWith = <Q, QE, QR, A, E, R, E2 = never>(
  token: Generation,
  questions: Questions<Q, QE, QR>,
  body: (answer: Effect.Effect<Q, QE, QR>) => Effect.Effect<Ending<A, E2>, E, R>
) => leaseTransaction(token, questions, body);

/** Hands over a write for the end of the transaction. Its refusal ends that. */
export type AtEnd<E> = (
  write: LastWrite<E>
) => Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>;

const activeTransaction = Effect.gen(function* findActive() {
  const sql = yield* SqlClient.SqlClient;
  return Option.getOrUndefined(
    yield* Effect.serviceOption(sql.transactionService)
  );
});

// It takes writes for the one transaction it was made in, while the work there runs. A
// savepoint of that work's own is another one: if it went back, its write would stay.
const collecting = <A, E, R, E2>(
  add: (write: LastWrite<E2>) => void,
  work: (atEnd: AtEnd<E2>) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* collectWrites() {
    const own = yield* activeTransaction;
    let open = true;
    let strayed = false;
    const atEnd: AtEnd<E2> = (write) =>
      activeTransaction.pipe(
        Effect.flatMap((active) => {
          if (open && own !== undefined && active === own) {
            add(write);
            return Effect.void;
          }
          strayed = true;
          return Effect.fail(halfDone());
        })
      );
    const value = yield* work(atEnd).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          open = false;
        })
      )
    );
    // Even if somebody caught that.
    return strayed ? yield* Effect.fail(halfDone()) : value;
  });

/**
 * Work that may run in a sequential `leaseTransaction`. There it needs no check and
 * no savepoint of its own, and its failure ends the whole transaction, even if somebody
 * catches it. Anywhere else, also behind a bare `check` or in a savepoint, it is
 * fenced by itself.
 *
 * `atEnd` is for a write that nothing in this transaction reads any more: whoever asks
 * for that row later in it still finds the old one. Either way it goes out, in the order
 * given, in front of the last lease check, and nobody can catch its refusal before that.
 * In a savepoint that `work` opens itself it refuses, and that ends the transaction.
 */
export const within = <A, E, R, E2 = never>(
  token: Generation,
  work: (atEnd: AtEnd<E2>) => Effect.Effect<A, E, R>
) =>
  Effect.flatMap(boundTo(token), (found) => {
    if (!found) {
      return fencedWith(token, nothing, () => {
        const last: LastWrite<E2>[] = [];
        return collecting<A, E, R, E2>((write) => {
          last.push(write);
        }, work).pipe(Effect.map((value) => ({ last, value })));
      });
    }
    return collecting<A, E, R, E2>((write) => {
      found.joined.push(write);
    }, work).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          found.broken = true;
        })
      )
    );
  });
