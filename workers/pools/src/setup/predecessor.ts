import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";

// Wait for old transactions too. An expired timestamp alone cannot prove
// that an earlier holder has finished writing. Never clear the lease here.
export const inspectPredecessor = (previous: Generation) =>
  Effect.gen(function* inspectLease() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ result: string }>`
      WITH held AS MATERIALIZED (
        SELECT owner, generation, expires_at FROM pool_leases
        WHERE pool = ${previous.pool} FOR UPDATE NOWAIT
      )
      SELECT CASE
        WHEN generation < ${previous.generation}::bigint THEN 'lease_inconsistent'
        WHEN generation <> ${previous.generation}::bigint OR owner <> ${previous.owner} THEN 'competitor'
        WHEN expires_at <= clock_timestamp() THEN 'expired'
        ELSE 'lease_wait'
      END AS result FROM held`;
    return rows.length === 1 ? rows[0]?.result : "lease_inconsistent";
  }).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "LockTimeoutError",
      () => Effect.succeed("lock_busy")
    )
  );
