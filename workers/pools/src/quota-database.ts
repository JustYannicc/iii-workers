import { randomInt } from "node:crypto";
import type { MessagePort } from "node:worker_threads";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

const challenge = Schema.Struct({
  pid: Schema.Int,
  a: Schema.Int,
  b: Schema.Int,
});
export type Challenge = typeof challenge.Type;
export const isChallenge = Schema.is(challenge);

// The sampler holds a fresh transaction lock on the same connection it
// will use for all its writes. No address or password crosses this channel.
export const confirmTarget = (port: MessagePort) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* challengeWriter() {
        const a = randomInt(1, 2_147_483_647);
        const b = randomInt(1, 2_147_483_647);
        const [held] = yield* sql<{
          pid: number;
        }>`SELECT pg_catalog.pg_backend_pid() AS pid
          WHERE current_user='pool_sampler' AND session_user=current_user
          AND pg_catalog.pg_try_advisory_xact_lock(${a}::int,${b}::int)`;
        if (!held) {
          return false;
        }
        return yield* Effect.callback<boolean>((resume) => {
          const reply = (answer: boolean) => {
            resume(Effect.succeed(answer));
          };
          port.once("message", reply);
          port.postMessage({ pid: held.pid, a, b });
          return Effect.sync(() => {
            port.off("message", reply);
          });
        }).pipe(Effect.timeout(750));
      })
    )
  ).pipe(
    privateSql,
    Effect.orElseSucceed(() => false)
  );

// A restored copy can have matching table OIDs, lease and routing state.
// Ask the running writer once at thread startup, never at a capture.
export const seesSampler = ({ pid, a, b }: Challenge) =>
  Effect.gen(function* verifyTarget() {
    const sql = yield* SqlClient.SqlClient;
    const [row] = yield* sql<{ shared: boolean }>`SELECT
      current_user='pool_writer' AND session_user=current_user
      AND current_schema()='public' AND current_schemas(false)=ARRAY['public']::name[]
      AND pg_catalog.to_regclass('gateway_route_state')='public.gateway_route_state'::regclass
      AND EXISTS(SELECT FROM pg_catalog.pg_locks
        WHERE locktype='advisory' AND granted AND mode='ExclusiveLock'
        AND pid=${pid} AND classid=${a}::oid AND objid=${b}::oid AND objsubid=2
        AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())) AS shared`;
    return row?.shared === true;
  }).pipe(
    privateSql,
    Effect.timeout(700),
    Effect.orElseSucceed(() => false)
  );
