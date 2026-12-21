import { PgClient } from "@effect/sql-pg";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { WriterSignals } from "gateway/managed";
import type { PoolService } from "gateway/managed";
import { fenced } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { managedSession } from "iii-effect-adapters/managed-postgres";
import { privateSql } from "iii-effect-adapters/private-sql";

type Mode = "off" | "snapshot_only" | "expected";

// A missing input or an unsuccessful start cannot turn expected sampling off.
export const samplingMode = (env: NodeJS.ProcessEnv): Mode | undefined => {
  if (
    env.POOLS_EXPECTED_INVENTORY_FILE !== undefined ||
    env.POOLS_SAMPLER_DATABASE_URL_FILE !== undefined
  ) {
    return "expected";
  }
  const mode = env.POOLS_SAMPLING_MODE;
  if (mode === "off" || mode === "snapshot_only" || mode === "expected") {
    return mode;
  }
  return undefined;
};

// The mode cannot change during a generation. If the commit reply was
// lost, confirm the same row without advancing the start of its interval.
export const writeSamplingMode = (token: Generation, mode: Mode) =>
  fenced(
    token,
    Effect.gen(function* recordMode() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET LOCAL statement_timeout = '750ms'`;
      // Watch holds the shared side during its final mode check and
      // incident writes. Retry outside this transaction if it got there first.
      const [lock] = yield* sql<{
        ready: boolean;
      }>`SELECT pg_catalog.pg_try_advisory_xact_lock(173047, 2) AS ready`;
      if (lock?.ready !== true) {
        return false;
      }
      const { pool, owner, generation } = token;
      const result = yield* sql`
        WITH written AS (
          INSERT INTO public.pool_sampling_mode AS prior (pool,owner,generation,mode)
          VALUES (${pool},${owner},${generation},${mode})
          ON CONFLICT (pool) DO UPDATE SET owner=excluded.owner,
            generation=excluded.generation, mode=excluded.mode, since_ms=DEFAULT
          WHERE prior.generation < excluded.generation
          RETURNING 1
        )
        SELECT 1 FROM written
        UNION ALL SELECT 1 FROM public.pool_sampling_mode
          WHERE pool=${pool} AND owner=${owner} AND generation=${generation}
          AND mode=${mode}`;
      return result.length === 1;
    })
  );

// This observation runs beside the other services. Neither readiness nor
// admission waits for it. Stay within one lease freshness window, including
// a database pause, and never publish an unconfirmed choice.
export const publishSamplingMode =
  (intent: Mode | undefined) =>
  (
    owner: Pick<Parameters<PoolService>[0], "token" | "fresh" | "isStopped">,
    config: Pick<
      Parameters<PoolService>[1],
      "expectedInventoryFile" | "database" | "renewMs" | "ttlMs"
    >
  ) =>
    Effect.gen(function* publishMode() {
      const recorder = yield* WriterSignals;
      const mode =
        config.expectedInventoryFile === undefined ? intent : "expected";
      if (!mode) {
        recorder?.record("sampling_mode_unconfirmed");
        return;
      }
      const attempt = Effect.gen(function* retryMode() {
        while (!owner.isStopped()) {
          if (owner.fresh()) {
            const confirmed = yield* writeSamplingMode(owner.token, mode).pipe(
              Effect.provide(
                managedSession(PgClient, 1500, {
                  url: config.database,
                  applicationName: "pools-sampling-mode",
                  connectTimeout: 1000,
                  startupParameters: {
                    default_transaction_isolation: "read committed",
                    statement_timeout: "750",
                    transaction_timeout: "1250",
                    idle_in_transaction_session_timeout: "1000",
                  },
                }),
                { local: true }
              ),
              privateSql,
              Effect.timeout(config.renewMs),
              Effect.orElseSucceed(() => false)
            );
            if (confirmed && owner.fresh()) {
              return true;
            }
          }
          yield* Effect.sleep(1000);
        }
        return false;
      });
      const confirmed = yield* attempt.pipe(
        Effect.timeout(config.ttlMs - config.renewMs),
        Effect.orElseSucceed(() => false)
      );
      if (!owner.isStopped()) {
        recorder?.record(
          confirmed ? `sampling_${mode}` : "sampling_mode_unconfirmed"
        );
      }
    });
