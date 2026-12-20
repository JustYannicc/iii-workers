// A small pool has a single consistency boundary: selection, holds, pins and
// policy revision move together. Never hold this lock across a provider call.
import { createHmac } from "node:crypto";

import { Effect, Option, Redacted, Schema, Semaphore } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { RoutingError, refusal } from "./types.ts";
import type { RouterOptions } from "./types.ts";

const Target = { provider: Schema.String, model: Schema.String };
const Account = { provider: Schema.String, account: Schema.String };
const Amount = {
  bucket: Schema.String,
  unit: Schema.Literals(["tokens", "requests", "micros", "basis_points"]),
  metered: Schema.Boolean,
  meter: Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      periodMs: Schema.Int,
      timeZone: Schema.String,
      cadence: Schema.Literals(["fixed", "calendar_day", "calendar_month"]),
    })
  ),
  observedAt: Schema.Int,
  amount: Schema.Int,
  resetAt: Schema.Int,
};
const HoldSchema = Schema.Struct({
  ...Target,
  ...Account,
  id: Schema.String,
  attempt: Schema.Literals([1, 2]),
  caller: Schema.String,
  credential: Schema.String,
  team: Schema.String,
  pin: Schema.NullOr(Schema.String),
  // Earlier holds remain recoverable, but cannot authorize another dispatch.
  authorization: Schema.optionalKey(Schema.String),
  qualified: Schema.optionalKey(Schema.Boolean),
  estimates: Schema.Array(Schema.Struct(Amount)),
});
const StateSchema = Schema.Struct({
  generation: Schema.Int,
  keyId: Schema.String,
  revision: Schema.Int,
  exclusions: Schema.Array(Schema.Struct(Target)),
  active: Schema.Array(HoldSchema),
  settled: Schema.Array(
    Schema.Struct({ ...Amount, provider: Schema.String, settledAt: Schema.Int })
  ),
  cooldowns: Schema.Array(Schema.Struct({ ...Account, retryAt: Schema.Int })),
  pins: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      account: Schema.String,
      until: Schema.Int,
      pending: Schema.optionalKey(Schema.String),
    })
  ),
});
export type State = typeof StateSchema.Type;
export type Hold = typeof HoldSchema.Type;

export const digest = ({ key, pool }: RouterOptions, ...parts: string[]) =>
  createHmac("sha256", Redacted.value(key))
    .update(JSON.stringify([pool, ...parts]))
    .digest("hex");

export const guarded = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.withTracerEnabled(false),
    Effect.mapError((failure) =>
      failure instanceof RoutingError ? failure : refusal("unavailable")
    )
  );

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(StateSchema));
type Work<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;

export const prune = (state: State, now: number, maxAgeMs: number): State => ({
  ...state,
  pins: state.pins.filter(
    (pin) =>
      pin.until > now ||
      (pin.pending !== undefined &&
        state.active.some((h) => h.id === pin.pending))
  ),
  cooldowns: state.cooldowns.filter((c) => c.retryAt > now),
  settled: state.settled.filter((c) =>
    c.metered ? c.resetAt > now : c.settledAt >= now - maxAgeMs
  ),
});

/** Live holds on one account, on every provider, from state this generation
 * owns. A replacement must recover the previous owner's holds first. */
export const holdsOn = (state: State, generation: number, account: string) =>
  state.generation === generation
    ? Effect.succeed(state.active.filter((h) => h.account === account).length)
    : Effect.fail(refusal("unavailable"));

/**
 * Reading another table after the pool row lock only sees a writer that
 * committed while we waited if each statement takes a new snapshot. Under
 * REPEATABLE READ the snapshot predates the wait, so refuse it.
 */
export const freshSnapshots = Effect.gen(function* freshSnapshots() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    level: string;
  }>`SELECT current_setting('transaction_isolation') AS level`;
  if (row?.level === "repeatable read") {
    return yield* refusal("unavailable");
  }
});

/**
 * Count the live holds on one account, on every provider, from inside the
 * caller's transaction, and take the pool row lock for it. This is the one
 * sanctioned way for another writer to lock route state: call it first after
 * the lease check, then write your own row. The lock holds to commit whatever
 * the count, so an admission either committed before (and is counted) or
 * waits and then sees your row. Keep the order lease, route state, your
 * table, and make no network call under it. It refuses a pool whose routers
 * do not read grant exclusions, since they would never see your row.
 */
export const liveHolds = (
  { pool, generation }: Pick<RouterOptions, "pool" | "generation">,
  account: string
) =>
  Effect.gen(function* countHolds() {
    const sql = yield* SqlClient.SqlClient;
    if (Option.isNone(yield* Effect.serviceOption(sql.transactionService))) {
      return yield* refusal("unavailable");
    }
    yield* freshSnapshots;
    const [row] = yield* sql<{
      body: string;
    }>`SELECT body FROM gateway_route_state WHERE pool = ${pool} FOR UPDATE`;
    if (!row) {
      return yield* refusal("unavailable");
    }
    const state = yield* decode(row.body);
    if (!state.keyId.startsWith("grants:v1:")) {
      return yield* refusal("unavailable");
    }
    return yield* holdsOn(state, generation, account);
  }).pipe(
    Effect.withTracerEnabled(false),
    // A serialization conflict stays retryable in the caller's transaction.
    Effect.mapError((failure) =>
      failure instanceof RoutingError ||
      (SqlError.isSqlError(failure) &&
        failure.reason._tag === "SerializationError")
        ? failure
        : refusal("unavailable")
    )
  );

export const makeStore = (options: RouterOptions) => {
  const { check, pool, generation, admissionCheck, grantExclusions } = options;
  // Old binaries require the bare digest. Mark only its stored verifier so
  // they refuse the pool even if the entire grant store later disappears.
  const original = digest(options, "key");
  const keyId =
    grantExclusions === undefined ? original : `grants:v1:${original}`;
  const lock = Semaphore.makeUnsafe(1);
  const transaction = <A>(work: Work<A>) =>
    guarded(
      Effect.gen(function* run() {
        const sql = yield* SqlClient.SqlClient;
        return yield* sql
          .withTransaction(
            Effect.gen(function* fenced() {
              yield* check;
              const result = yield* work;
              yield* check;
              return result;
            })
          )
          .pipe(
            Effect.retry({
              times: 3,
              while: (error) =>
                SqlError.isSqlError(error) &&
                error.reason._tag === "SerializationError",
            }),
            lock.withPermits(1)
          );
      })
    );

  const read = (mode: "read" | "write" | "initialize") =>
    Effect.gen(function* load() {
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<{
        body: string;
      }>`SELECT body FROM gateway_route_state
      WHERE pool = ${pool} ${mode === "read" ? sql`` : sql`FOR UPDATE`}`;
      if (!row) {
        return yield* refusal("unavailable");
      }
      const state = yield* decode(row.body);
      const upgrade =
        mode === "initialize" &&
        grantExclusions !== undefined &&
        state.keyId === original;
      if (
        (!upgrade && state.keyId !== keyId) ||
        state.generation > generation
      ) {
        return yield* refusal("unavailable");
      }
      return state;
    });

  const initialize = transaction(
    Effect.gen(function* init() {
      if (
        !pool.trim() ||
        Redacted.value(options.key).length < 32 ||
        ![
          generation,
          options.maxAgeMs,
          options.maxWaitMs,
          options.pinMs,
          options.maxQueue,
        ].every((n) => Number.isSafeInteger(n) && n > 0)
      ) {
        return yield* refusal("unavailable");
      }
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE IF NOT EXISTS gateway_route_state(
      pool text PRIMARY KEY, body text NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS gateway_policy_audit(
      pool text NOT NULL, revision bigint NOT NULL, actor text NOT NULL,
      provider text NOT NULL, model text NOT NULL, enabled boolean NOT NULL,
      changed_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(pool,revision))`;
      // Replacement must not silently restore default-on policy after loss of state.
      if (generation === 1) {
        const empty: State = {
          generation,
          keyId,
          revision: 0,
          exclusions: [],
          active: [],
          settled: [],
          cooldowns: [],
          pins: [],
        };
        yield* sql`INSERT INTO gateway_route_state(pool,body) VALUES(${pool},${JSON.stringify(empty)})
        ON CONFLICT(pool) DO NOTHING`;
      }
      const state = yield* read("initialize");
      const [audit] = yield* sql<{
        revision: string;
      }>`SELECT COALESCE(MAX(revision),0)::text AS revision
      FROM gateway_policy_audit WHERE pool = ${pool}`;
      if (Number(audit?.revision) !== state.revision) {
        return yield* refusal("unavailable");
      }
      if (admissionCheck) {
        yield* admissionCheck;
      }
      if (grantExclusions) {
        yield* grantExclusions;
        if (state.keyId !== keyId) {
          // The preflight, transition and final generation check commit together.
          const marked = JSON.stringify({ ...state, keyId });
          const [saved] = yield* sql<{
            body: string;
          }>`UPDATE gateway_route_state SET body = ${marked} WHERE pool = ${pool} RETURNING body`;
          if (saved?.body !== marked) {
            return yield* refusal("unavailable");
          }
        }
      }
    })
  );

  const locked = <A>(work: (state: State) => Work<A>, recovering = false) =>
    transaction(
      Effect.gen(function* underLock() {
        const state = yield* read("write");
        if (!recovering && state.generation !== generation) {
          return yield* refusal("unavailable");
        }
        return yield* work(state);
      })
    );
  const inspect = <A>(work: (state: State) => Work<A>) => locked(work);
  const update = <A>(
    change: (state: State, now: number) => Work<readonly [State, A]>,
    recovering = false
  ) =>
    locked(
      (state) =>
        Effect.gen(function* write() {
          const sql = yield* SqlClient.SqlClient;
          const [clock] = yield* sql<{
            ms: string;
          }>`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`;
          const now = Number(clock?.ms);
          if (!Number.isSafeInteger(now)) {
            return yield* refusal("unavailable");
          }
          const [next, result] = yield* change(
            prune(state, now, options.maxAgeMs),
            now
          );
          yield* sql`UPDATE gateway_route_state SET body = ${JSON.stringify(next)} WHERE pool = ${pool}`;
          return result;
        }),
      recovering
    );
  const readCurrent = Effect.gen(function* readUnderLease() {
    yield* check;
    const state = yield* read("read");
    if (state.generation !== generation) {
      return yield* refusal("unavailable");
    }
    yield* check;
    return state;
  });
  const current = guarded(
    Effect.gen(function* current() {
      const sql = yield* SqlClient.SqlClient;
      // Capacity sampling already owns a transaction. Standalone discovery
      // also keeps the lease row locked until its read finishes.
      const active = yield* Effect.serviceOption(sql.transactionService);
      return yield* Option.isSome(active)
        ? readCurrent
        : sql.withTransaction(readCurrent);
    })
  );
  return { initialize, update, current, inspect };
};
