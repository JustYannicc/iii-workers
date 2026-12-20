// Other writers that must not act on an account while a turn holds it (a
// vault swap, a grant redemption) take the router's pool row lock here.
import { Effect, Option } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { decode } from "./store.ts";
import type { State } from "./store.ts";
import { RoutingError, refusal } from "./types.ts";
import type { RouterOptions } from "./types.ts";

/** Live holds on one account, on every provider, from state this generation
 * owns. A replacement must recover the previous owner's holds first. */
export const holdsOn = (state: State, generation: number, account: string) =>
  state.generation === generation
    ? Effect.succeed(state.active.filter((h) => h.account === account).length)
    : Effect.fail(refusal("unavailable"));

/**
 * A read after the pool row lock sees a writer that committed while we waited
 * only if each statement takes a new snapshot: READ COMMITTED (or READ
 * UNCOMMITTED, which PostgreSQL runs as it). REPEATABLE READ and SERIALIZABLE
 * take theirs at the first statement, before the wait.
 */
export const snapshotPerStatement = (level: string | undefined) =>
  level === "read committed" || level === "read uncommitted";

const isolation = Effect.gen(function* isolation() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    level: string;
  }>`SELECT current_setting('transaction_isolation') AS level`;
  return row?.level;
});

/**
 * Count the live holds on one account, on every provider, from inside the
 * caller's READ COMMITTED transaction, and take the pool row lock for it.
 * This is the one sanctioned way for another writer to lock route state: call
 * it first after the lease check, then write your own row. The lock holds to
 * commit whatever the count, so an admission either committed before (and is
 * counted) or waits and then sees your row. Keep the order lease, route
 * state, your table, and make no network call under it. It refuses when the
 * `pool_account_audit` this transaction's search path finds is not in the
 * schema of the route state it locked, since routers would read another
 * journal than the one you write. It refuses a pool whose routers were set
 * up without a grant-exclusion feed. That mark shows only that they read
 * some feed, not that the feed is `journalExclusions`: the runtime passes it.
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
    if (!snapshotPerStatement(yield* isolation)) {
      return yield* refusal("unavailable");
    }
    // Compare against the table whose row is locked, in the same statement.
    const [row] = yield* sql<{
      body: string;
      together: boolean | null;
    }>`SELECT s.body,
      r.relnamespace = (SELECT relnamespace FROM pg_catalog.pg_class
        WHERE oid = pg_catalog.to_regclass('pool_account_audit')) AS together
      FROM gateway_route_state s
      JOIN pg_catalog.pg_class r ON r.oid = s.tableoid
      WHERE s.pool = ${pool} FOR UPDATE OF s`;
    if (!row || row.together !== true) {
      return yield* refusal("unavailable");
    }
    const state = yield* decode(row.body);
    if (!state.keyId.startsWith("grants:v1:")) {
      return yield* refusal("unavailable");
    }
    return yield* holdsOn(state, generation, account);
  }).pipe(
    Effect.withTracerEnabled(false),
    // A deadlock (from a caller outside the lock order) or serialization
    // conflict aborts the caller's transaction, which it may retry.
    Effect.mapError((failure) =>
      failure instanceof RoutingError ||
      (SqlError.isSqlError(failure) &&
        (failure.reason._tag === "SerializationError" ||
          failure.reason._tag === "DeadlockError"))
        ? failure
        : refusal("unavailable")
    )
  );
