// Look at a pool's lease without a lock. `lookup` in generation.ts reads the row
// FOR KEY SHARE. That writes to the log, so it waits for a commit, and a disk that
// stalls for seconds holds up every look at a pool that is otherwise in order.
//
// Only for a status. It proves nothing about the moment after it: whatever
// admits, charges or stores anything needs `check` or `fenced`.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { LeaseLost } from "./generation.ts";
import type { Generation } from "./generation.ts";

/** The database answers but takes no writes, so nobody can renew a lease in it. */
export class DatabaseReadOnly extends Schema.TaggedError<DatabaseReadOnly>()(
  "DatabaseReadOnly",
  {}
) {}

/**
 * The generation that `owner` holds now. A lock would fail on a server that
 * became read-only or was replaced by its copy, so the same statement asks for
 * that, and it comes first: on a copy that lags a live lease can look expired.
 */
export const lookAt = (pool: string, owner: string) =>
  Effect.gen(function* readWithoutLock() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ readOnly: boolean; generation: string | null }>`
      SELECT pg_catalog.pg_is_in_recovery()
          OR pg_catalog.current_setting('transaction_read_only')::boolean AS "readOnly",
        (SELECT generation::text FROM pool_leases
          WHERE pool = ${pool} AND owner = ${owner}
            AND expires_at > pg_catalog.clock_timestamp()) AS generation`;
    if (row?.readOnly !== false) {
      return yield* new DatabaseReadOnly();
    }
    const generation = Number(row.generation ?? 0);
    if (!Number.isSafeInteger(generation) || generation < 1) {
      return yield* new LeaseLost();
    }
    return generation;
  });

/** Fails unless exactly this generation holds the lease. */
export const lookAtLease = (token: Generation) =>
  Effect.flatMap(lookAt(token.pool, token.owner), (generation) =>
    generation === token.generation ? Effect.void : Effect.fail(new LeaseLost())
  );
