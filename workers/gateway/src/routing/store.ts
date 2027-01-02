// A small pool has a single consistency boundary: selection, holds, pins and
// policy revision move together. Never hold this lock across a provider call.
import { createHmac } from "node:crypto";

import { Effect, Option, Redacted, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { lockCreation } from "iii-effect-adapters/generation";
import type { Ending } from "iii-effect-adapters/generation";
import {
  ask,
  both,
  nothing,
  question,
  unread,
} from "iii-effect-adapters/questions";
import type { Questions } from "iii-effect-adapters/questions";

import type { Patience } from "./outage.ts";
import { unexpired } from "./settlements.ts";
import type { CommitObserver } from "./transaction.ts";
import { transactionWith } from "./transaction.ts";
import { RoutingError, refusal } from "./types.ts";
import type { Exclusion, RouterOptions } from "./types.ts";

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
  lastResort: Schema.optionalKey(
    Schema.Struct({
      previous: Schema.NullOr(Schema.String),
      // Only for diagnosing a missing reading. Never authorizes a send.
      scope: Schema.optionalKey(Schema.String),
    })
  ),
  estimates: Schema.Array(Schema.Struct(Amount)),
});
export const StateSchema = Schema.Struct({
  generation: Schema.Int,
  keyId: Schema.String,
  revision: Schema.Int,
  exclusions: Schema.Array(Schema.Struct(Target)),
  active: Schema.Array(HoldSchema),
  // Running totals per subscription limit, oldest first (settlements.ts).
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

export const digest = (
  { key, pool }: Pick<RouterOptions, "key" | "pool">,
  ...parts: string[]
) =>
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

export const decode = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StateSchema)
);
type Work<A> = Effect.Effect<A, unknown, SqlClient.SqlClient>;
type Closing<A> = Work<Ending<A, unknown, SqlClient.SqlClient>>;
/** The exclusions this transaction asked for, if it did. */
type Blocked = Work<readonly Exclusion[]>;

export const prune = (state: State, now: number, maxAgeMs: number): State => ({
  ...state,
  pins: state.pins.filter(
    (pin) =>
      pin.until > now ||
      (pin.pending !== undefined &&
        state.active.some((h) => h.id === pin.pending))
  ),
  cooldowns: state.cooldowns.filter((c) => c.retryAt > now),
  settled: unexpired(state.settled, now, maxAgeMs),
});

export const makeStore = (options: RouterOptions) => {
  const { check, pool, generation, admissionCheck, grantExclusions } = options;
  // Old binaries require the bare digest. Mark only its stored verifier so
  // they refuse the pool even if the entire grant store later disappears.
  const original = digest(options, "key");
  const keyId =
    grantExclusions === undefined ? original : `grants:v1:${original}`;
  const lock = Semaphore.makeUnsafe(1);
  // A patient write waits for the database while it holds the lock, so one
  // caller asks for it and the others queue behind that one.
  const asking = <Q, A>(
    questions: Questions<Q, unknown, SqlClient.SqlClient>,
    work: (answer: Work<Q>) => Closing<A>,
    observer?: CommitObserver<A>,
    patience?: Patience<A>
  ) =>
    guarded(
      lock.withPermits(1)(
        transactionWith(options, questions, work, observer, patience)
      )
    );
  const transaction = <A>(work: Work<A>) =>
    asking(nothing, () => work.pipe(Effect.map((value) => ({ value }))));

  const stored = (mode: "read" | "write" | "initialize") =>
    question(
      (sql) => sql`SELECT body FROM gateway_route_state
      WHERE pool = ${pool} ${mode === "read" ? sql`` : sql`FOR UPDATE`}`,
      Schema.Struct({ body: Schema.String }),
      (rows) => load(mode, rows)
    );
  const load = (
    mode: "read" | "write" | "initialize",
    [row]: readonly { readonly body: string }[]
  ) =>
    Effect.gen(function* decodeState() {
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

  const separately: Questions<
    readonly Exclusion[],
    unknown,
    SqlClient.SqlClient
  > = () => ({
    statements: [],
    answer: () =>
      Effect.gen(function* askOneByOne() {
        if (admissionCheck) {
          yield* admissionCheck;
        }
        return grantExclusions ? yield* grantExclusions : [];
      }),
  });
  // Asked behind the row lock, or one that commits meanwhile could be missed.
  // A statement that PostgreSQL refuses ends its whole packet, before anybody has
  // decided whether the exclusions are needed at all. Then they are asked alone, and
  // fail only who needs them: an unknown model is still told as one.
  const withExclusions = <A>(
    work: (
      exclusions: Questions<Blocked>
    ) => Effect.Effect<A, RoutingError, SqlClient.SqlClient>
  ) =>
    Effect.suspend(() => {
      const { exclusions } = options;
      const alone = unread(separately);
      if (!exclusions) {
        return work(alone);
      }
      let refused = false;
      const together: Questions<Blocked> = (sql) => {
        refused = false;
        const { answer, failed, statements } = unread(exclusions)(sql);
        return {
          answer,
          statements,
          failed: (packet) => {
            refused = packet.reason._tag !== "ConnectionError";
            failed?.(packet);
          },
        };
      };
      return work(together).pipe(
        Effect.catchIf(
          () => refused,
          () => work(alone)
        )
      );
    });

  const createTables = transaction(
    Effect.gen(function* prepare() {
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
      yield* lockCreation("gateway_route_state", "gateway_policy_audit");
      yield* sql`CREATE TABLE IF NOT EXISTS gateway_route_state(
      pool text PRIMARY KEY, body text NOT NULL)`;
      yield* sql`CREATE TABLE IF NOT EXISTS gateway_policy_audit(
      pool text NOT NULL, revision bigint NOT NULL, actor text NOT NULL,
      provider text NOT NULL, model text NOT NULL, enabled boolean NOT NULL,
      changed_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(pool,revision))`;
    })
  );

  // Release the creation lock before taking route rows or checking feeds.
  const initializeState = transaction(
    Effect.gen(function* init() {
      const sql = yield* SqlClient.SqlClient;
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
      const state = yield* ask(stored("initialize"));
      const [audit] = yield* sql<{
        revision: string;
      }>`SELECT COALESCE(MAX(revision),0)::text AS revision
      FROM gateway_policy_audit WHERE pool = ${pool}`;
      if (Number(audit?.revision) !== state.revision) {
        return yield* refusal("unavailable");
      }
      // The first admission then knows already where to ask.
      yield* ask(options.exclusions ?? separately);
      if (grantExclusions && state.keyId !== keyId) {
        // The preflight, transition and final generation check commit together.
        const marked = JSON.stringify({ ...state, keyId });
        const [saved] = yield* sql<{
          body: string;
        }>`UPDATE gateway_route_state SET body = ${marked} WHERE pool = ${pool} RETURNING body`;
        if (saved?.body !== marked) {
          return yield* refusal("unavailable");
        }
      }
    })
  );

  const initialize = createTables.pipe(Effect.andThen(initializeState));

  const clock = question(
    (sql) =>
      sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000)::text AS ms`,
    Schema.Struct({ ms: Schema.String }),
    ([sample]) => {
      const now = Number(sample?.ms);
      return Number.isSafeInteger(now)
        ? Effect.succeed(now)
        : Effect.fail(refusal("unavailable"));
    }
  );
  const owned = (state: State, recovering: boolean) =>
    recovering || state.generation === generation
      ? Effect.void
      : Effect.fail(refusal("unavailable"));

  /** Decides on one account, so it asks for the exclusions as well. */
  const inspect = <A>(work: (state: State, blocked?: Blocked) => Work<A>) =>
    withExclusions((exclusions) =>
      asking(both(stored("write"), exclusions), (answer) =>
        Effect.gen(function* underLock() {
          const [state, blocked] = yield* answer;
          yield* owned(state, false);
          return { value: yield* work(state, blocked) };
        })
      )
    );
  const update = <A>(
    change: (
      state: State,
      now: number,
      blocked?: Blocked
    ) => Work<readonly [State, A]>,
    recovering = false,
    observer?: CommitObserver<A>,
    patience?: Patience<A>,
    // Whether the change picks an account, and so needs the exclusions.
    choosing = false
  ) => {
    const save = (body: string) =>
      observer
        ? question(
            (sql) => sql`UPDATE gateway_route_state SET body = ${body}
              WHERE pool = ${pool} RETURNING body`,
            Schema.Struct({ body: Schema.String }),
            ([saved]) =>
              saved?.body === body
                ? Effect.void
                : Effect.fail(refusal("conflict"))
          )
        : question(
            (sql) => sql`UPDATE gateway_route_state SET body = ${body}
              WHERE pool = ${pool} RETURNING pool`,
            Schema.Unknown,
            (rows) =>
              rows.length === 1
                ? Effect.void
                : Effect.fail(refusal("unavailable"))
          );
    const write = (exclusions: Questions<Blocked>) =>
      asking(
        both(both(stored("write"), clock), exclusions),
        (answer) =>
          Effect.gen(function* changeState() {
            const [[state, now], blocked] = yield* answer;
            yield* owned(state, recovering);
            const [next, value] = yield* change(
              prune(state, now, options.maxAgeMs),
              now,
              blocked
            );
            return { last: save(JSON.stringify(next)), value };
          }),
        observer,
        patience
      );
    return choosing ? withExclusions(write) : write(unread(separately));
  };
  const readCurrent = Effect.gen(function* readUnderLease() {
    yield* check;
    const state = yield* ask(stored("read"));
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
