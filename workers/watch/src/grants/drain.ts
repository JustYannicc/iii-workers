// A grant redemption changes the account at the provider, so it waits out every live request on
// the account first, the way a vault swap does. The `draining` row is itself an exclusion: from
// its commit, routers admit nothing new on the account, on any provider.
import { Clock, Effect, Exit } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { GrantUnavailable, leased, locate, refuse } from "./fence.ts";
import type { GrantLease } from "./fence.ts";
import {
  ATTEMPT_COLUMNS,
  ACTIVE_STATES,
  attemptTime,
  auditInsert,
  mapAttempt,
} from "./store.ts";
import type { AttemptRow, GrantAttempt, PrepareGrantAttempt } from "./store.ts";
import { abandonGrantAttempt, announce } from "./transitions.ts";

/** The longest a redemption may wait for live requests, matching the vault's bound. */
export const MAX_DRAIN_MS = 120_000;
export const DEFAULT_DRAIN_MS = 90_000;
const POLL_MS = 50;

/**
 * Routing's `liveHolds` from the gateway's `routing/drain.ts`: inside the caller's READ
 * COMMITTED transaction it takes the route state's row lock for the pool and counts live holds
 * on the account, on every provider. It fails for another generation's route state.
 */
export type LiveHolds = (
  lease: { readonly pool: string; readonly generation: number },
  account: string
) => Effect.Effect<number, unknown, SqlClient.SqlClient>;

export interface GrantDrain {
  /** The slots this pool serves. A grant on any other account is refused. */
  readonly accounts: readonly string[];
  readonly liveHolds: LiveHolds;
  /** The vault's unresolved slots, read in the same transaction after liveHolds. */
  readonly journalExclusions: (options: {
    readonly pool: string;
  }) => Effect.Effect<
    readonly { readonly account: string }[],
    unknown,
    SqlClient.SqlClient
  >;
  /** How long to wait for live requests to finish, at most two minutes. */
  readonly drainMs: number;
}

const validDrain = (drain: GrantDrain, account: string) =>
  drain.accounts.includes(account) &&
  Number.isSafeInteger(drain.drainMs) &&
  drain.drainMs >= 1 &&
  drain.drainMs <= MAX_DRAIN_MS;

// Lease first (the caller's fence), then route state here, then this store.
const countHolds = (lease: GrantLease, account: string, drain: GrantDrain) =>
  Effect.gen(function* lockRoute() {
    if (!validDrain(drain, account)) {
      return yield* refuse("routing");
    }
    const count = yield* drain
      .liveHolds({ generation: lease.generation, pool: lease.pool }, account)
      .pipe(
        // Keep a conflict intact so the fence retries the whole transaction.
        Effect.mapError((failure) =>
          SqlError.isSqlError(failure) &&
          (failure.reason._tag === "SerializationError" ||
            failure.reason._tag === "DeadlockError")
            ? failure
            : new GrantUnavailable({ reason: "routing" })
        )
      );
    if (!Number.isSafeInteger(count) || count < 0) {
      return yield* refuse("routing");
    }
    return count;
  });

// Lease, route state, then this store: the route state is already locked by `countHolds`.
const lockedStore = (lease: GrantLease) =>
  Effect.gen(function* routersReadThisStore() {
    const schema = yield* locate("locked");
    const sql = yield* SqlClient.SqlClient;
    // `liveHolds` proves only that routers read some exclusion feed. This mark proves that a
    // router of this generation read this store's, so a draining row keeps admissions off.
    const [mark] = yield* sql<{ current: boolean }>`SELECT
      generation = ${lease.generation}::bigint AS current
      FROM ${sql.literal(schema)}.watch_grant_feed WHERE pool = ${lease.pool}`;
    if (mark?.current !== true) {
      return yield* refuse("routing");
    }
    return schema;
  });

// This generation's drains whose bound has passed, abandoned whoever was waiting on them.
const expired = (
  schema: string,
  lease: GrantLease,
  at: number,
  account?: string
) =>
  Effect.gen(function* abandonExpired() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ account_id: string }>`
      UPDATE ${sql.literal(schema)}.watch_grant_attempts
      SET state = 'abandoned', updated_at = ${attemptTime(at)}
      WHERE pool = ${lease.pool} AND generation = ${lease.generation}
        AND state = 'draining' AND pg_catalog.clock_timestamp() >= drain_deadline
        ${account === undefined ? sql`` : sql`AND account_id = ${account}`}
      RETURNING account_id`;
  });

export interface DrainBegun {
  readonly attempt: GrantAttempt;
  /** False when another attempt holds the account or this grant: nothing was written. */
  readonly created: boolean;
}

/**
 * In one transaction: the lease check, `liveHolds` (the route state's row lock), then a
 * `draining` row whatever the count. A second attempt on the same account or grant answers the
 * existing row instead.
 */
export const beginGrantDrain = (
  lease: GrantLease,
  drain: GrantDrain,
  input: PrepareGrantAttempt
) =>
  leased(
    lease,
    Effect.gen(function* beginDrain() {
      yield* countHolds(lease, input.accountId, drain);
      const schema = yield* lockedStore(lease);
      // A separate statement after the route lock sees any reservation
      // that committed while we waited. Keep the lock through our insert.
      const swaps = yield* drain
        .journalExclusions({ pool: lease.pool })
        .pipe(
          Effect.mapError(
            () => new GrantUnavailable({ reason: "journal_unavailable" })
          )
        );
      if (swaps.some(({ account }) => account === input.accountId)) {
        return yield* refuse("swap_open");
      }
      const sql = yield* SqlClient.SqlClient;
      const table = sql`${sql.literal(schema)}.watch_grant_attempts`;
      const createdAt = attemptTime(input.createdAt);
      // A waiter that stopped without abandoning its drain leaves it to the next one.
      yield* expired(schema, lease, input.createdAt, input.accountId);
      yield* auditInsert(input.audit, schema);
      const [inserted] = yield* sql<AttemptRow>`INSERT INTO ${table} (
          attempt_id, pool, generation, account_id, grant_id, provider, state,
          created_at, updated_at, drain_deadline, before_state, expected_state
        ) VALUES (
          ${input.attemptId}, ${lease.pool}, ${lease.generation}, ${input.accountId},
          ${input.grantId}, ${input.provider}, 'draining', ${createdAt}, ${createdAt},
          pg_catalog.clock_timestamp() + ${drain.drainMs}::bigint * interval '1 millisecond',
          ${JSON.stringify(input.before)}, ${JSON.stringify(input.expected)}
        ) ON CONFLICT DO NOTHING
        RETURNING ${sql.literal(ATTEMPT_COLUMNS)}`;
      if (inserted !== undefined) {
        return { attempt: mapAttempt(inserted), created: true };
      }
      const [existing] =
        yield* sql<AttemptRow>`SELECT ${sql.literal(ATTEMPT_COLUMNS)}
        FROM ${table}
        WHERE pool = ${lease.pool} AND account_id = ${input.accountId}
          AND ((provider = ${input.provider} AND grant_id = ${input.grantId}
              AND state <> 'abandoned')
            OR state IN ${sql.in(ACTIVE_STATES)})
        ORDER BY CASE WHEN provider = ${input.provider} AND grant_id = ${input.grantId}
          THEN 0 ELSE 1 END, created_at
        LIMIT 1`;
      if (existing === undefined) {
        return yield* refuse("store");
      }
      return { attempt: mapAttempt(existing), created: false };
    })
  ).pipe(
    Effect.tap(({ attempt, created }) =>
      created ? announce(attempt.accountId, "draining") : Effect.void
    )
  );

/**
 * One drain step, in one transaction: the lease check, `liveHolds`, then `prepared` at zero
 * holds, `abandoned` once the database's clock passes the bound, or still `draining`.
 */
export const stepGrantDrain = (
  lease: GrantLease,
  drain: GrantDrain,
  attempt: Pick<GrantAttempt, "attemptId" | "accountId">,
  at: number
) =>
  leased(
    lease,
    Effect.gen(function* drainStep() {
      const holds = yield* countHolds(lease, attempt.accountId, drain);
      const schema = yield* lockedStore(lease);
      const sql = yield* SqlClient.SqlClient;
      const [row] = yield* sql<AttemptRow>`
        UPDATE ${sql.literal(schema)}.watch_grant_attempts
        SET state = CASE
            WHEN pg_catalog.clock_timestamp() >= drain_deadline THEN 'abandoned'
            WHEN ${holds}::bigint = 0 THEN 'prepared'
            ELSE 'draining' END,
          updated_at = ${attemptTime(at)}
        WHERE attempt_id = ${attempt.attemptId} AND account_id = ${attempt.accountId}
          AND pool = ${lease.pool} AND generation = ${lease.generation}
          AND state = 'draining'
        RETURNING ${sql.literal(ATTEMPT_COLUMNS)}`;
      if (row === undefined) {
        // Recovery or another step already moved it.
        return yield* refuse("store");
      }
      return mapAttempt(row);
    })
  );

/**
 * Abandons this generation's drains whose bound has passed, for a runtime to call now and then:
 * a waiter that stopped without abandoning its row would otherwise keep the account out of
 * routing until the next takeover.
 */
export const sweepGrantDrains = (lease: GrantLease, at: number) =>
  leased(
    lease,
    Effect.gen(function* sweep() {
      const schema = yield* locate("beside");
      yield* expired(schema, lease, at);
    })
  );

/** Abandons this generation's expired drain on one account, if its waiter stopped. */
export const releaseExpiredDrain = (
  lease: GrantLease,
  account: string,
  at: number
) =>
  leased(
    lease,
    Effect.gen(function* release() {
      const schema = yield* locate("beside");
      yield* expired(schema, lease, at, account);
    })
  );

export type DrainResult =
  | { readonly kind: "prepared"; readonly attempt: GrantAttempt }
  | { readonly kind: "abandoned"; readonly attempt: GrantAttempt }
  | { readonly kind: "existing"; readonly attempt: GrantAttempt };

const waitUntilIdle = (
  lease: GrantLease,
  drain: GrantDrain,
  attempt: GrantAttempt,
  now: () => number
): Effect.Effect<DrainResult, GrantUnavailable, SqlClient.SqlClient> =>
  Effect.gen(function* waitForIdle() {
    // The database's clock bounds the drain. This local bound only ends a wait whose steps
    // keep failing to commit; it never authorizes anything.
    const giveUp = (yield* Clock.currentTimeMillis) + drain.drainMs + 1000;
    while (true) {
      const stepped = yield* stepGrantDrain(lease, drain, attempt, now());
      if (stepped.state === "prepared") {
        return { attempt: stepped, kind: "prepared" };
      }
      if (stepped.state === "abandoned") {
        return { attempt: stepped, kind: "abandoned" };
      }
      if ((yield* Clock.currentTimeMillis) >= giveUp) {
        return yield* refuse("routing");
      }
      yield* Effect.sleep(POLL_MS);
    }
  });

/**
 * Begins a drain and waits until the account has no live holds (`prepared`) or the bound runs
 * out (`abandoned`). Only the wait can be interrupted. When it fails or is interrupted, the
 * draining row is abandoned; if even that cannot commit, recovery abandons it later.
 */
export const drainGrantAttempt = (
  lease: GrantLease,
  drain: GrantDrain,
  input: PrepareGrantAttempt,
  now: () => number
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* drainToPrepared() {
      const begun = yield* beginGrantDrain(lease, drain, input);
      if (!begun.created) {
        return {
          attempt: begun.attempt,
          kind: "existing",
        } satisfies DrainResult;
      }
      return yield* restore(
        waitUntilIdle(lease, drain, begun.attempt, now)
      ).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit)
            ? abandonGrantAttempt(lease, begun.attempt, now()).pipe(
                Effect.tapCause(() =>
                  Effect.logWarning("grant_drain_abandon_failed")
                ),
                Effect.ignoreCause
              )
            : Effect.void
        )
      );
    })
  );
