import { Effect } from "effect";
import { constUndefined } from "effect/Function";
import { SqlClient } from "effect/sql";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

export type InactiveSampling = "off" | "snapshot_only";

// Read the lease and mode in one snapshot without blocking renewal.
// Publishing the heartbeat independently rechecks ownership.
const readMode = ({ pool, owner, generation }: Generation) =>
  Effect.gen(function* verifyMode() {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ mode: string | null }>`
      SELECT CASE WHEN m.mode IN ('off','snapshot_only')
        AND m.since_ms BETWEEN 1 AND floor(extract(epoch FROM clock_timestamp()) * 1000)
        AND NOT EXISTS (
          SELECT 1 FROM watch_readings
          WHERE at_ms >= m.since_ms AND payload::jsonb->>'regular'='true'
        ) THEN m.mode END AS mode
      FROM pool_watch.pool_sampling_mode m
      JOIN pool_leases l USING (pool, owner, generation)
      WHERE l.pool=${pool} AND l.owner=${owner} AND l.generation=${generation}
        AND l.expires_at > clock_timestamp()
      LIMIT 2`;
    const mode = rows[0]?.mode;
    return rows.length === 1 && (mode === "off" || mode === "snapshot_only")
      ? mode
      : undefined;
  });

export const inactiveSampling = (token: Generation) =>
  readMode(token).pipe(Effect.orElseSucceed(constUndefined));

// Serialize the final check with publication even before a mode row
// exists. Take the snapshot after the advisory lock, before locking the
// lease. Slow mode reads must not delay a renewal. A failed read rolls
// back to its savepoint so the ordinary alarm writes can still proceed.
export const whenSamplingExpected = <A, E, R>(
  token: Generation,
  record: Effect.Effect<A, E, R>
) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* recheckMode() {
        yield* sql`SELECT pg_catalog.pg_advisory_xact_lock_shared(173047, 2)`;
        const inactive = yield* sql
          .withTransaction(readMode(token))
          .pipe(Effect.orElseSucceed(constUndefined));
        if (!inactive) {
          yield* fenced(token, record);
        }
      })
    )
  );
