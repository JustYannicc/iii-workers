import { PgClient } from "@effect/sql-pg";
import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";
import { postgresTransport } from "iii-effect-adapters/postgres-transport";
import { privateSql } from "iii-effect-adapters/private-sql";
import type { Route } from "pool-routing";
import { grantPhases } from "watch/grants";

import { journalTable } from "../proxy/account-drain.ts";
import { decode, digest } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import { requireNoGrantStore } from "./grant-recovery.ts";
import { teamAvailability } from "./team-availability.ts";

const unknown = Effect.fail("unverified" as const);

// A single MVCC view, never the admission transaction or the grant feed
// (which takes locks and can mark the store). Read no credential data.
export const readAvailability = (
  config: TeamConfig,
  token: Generation,
  hasGrants: boolean,
  routes: readonly Route[]
) =>
  SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* read() {
        yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
        const { table, regclass } = yield* journalTable("reserve");
        const [row] = yield* sql<{ body: string; ms: string }>`SELECT r.body,
      floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS ms
      FROM gateway_route_state r JOIN pool_leases l USING (pool)
      WHERE r.pool = ${token.pool} AND l.owner = ${token.owner}
      AND l.generation = ${token.generation} AND l.expires_at > clock_timestamp()
      AND NOT pg_catalog.row_security_active(${regclass})
      AND NOT pg_catalog.row_security_active('gateway_route_state')`;
        if (!row || config.pool !== token.pool) {
          return yield* unknown;
        }
        const state = yield* decode(row.body);
        const key = digest({ pool: config.pool, key: config.routing }, "key");
        if (
          state.generation !== token.generation ||
          state.keyId !== `grants:v1:${key}`
        ) {
          return yield* unknown;
        }
        const held = yield* sql<{
          account: string;
        }>`SELECT DISTINCT account FROM ${table}
      WHERE pool=${token.pool}
      AND (phase IN ('disconnecting','disconnected') OR outcome IS NULL
        OR (outcome='uncertain' AND reconciled_at IS NULL))`;
        const blocked = new Set(held.map((r) => r.account));
        if (hasGrants) {
          const phases = yield* grantPhases(token.pool);
          for (const { slot } of phases) {
            blocked.add(slot);
          }
          const [feed] = yield* sql`SELECT 1 FROM watch_grant_feed
        WHERE pool=${token.pool} AND generation=${token.generation}
        AND NOT EXISTS (SELECT 1 FROM watch_grant_attempts
          WHERE pool IS NULL OR (pool=${token.pool} AND generation>${token.generation}))`;
          if (!feed) {
            return yield* unknown;
          }
        } else {
          yield* requireNoGrantStore;
        }
        const now = yield* Clock.currentTimeMillis;
        const databaseTime = Number(row.ms);
        if (
          !Number.isSafeInteger(databaseTime) ||
          Math.abs(now - databaseTime) > 1000
        ) {
          return yield* unknown;
        }
        const sample = teamAvailability(
          config,
          routes,
          state,
          blocked,
          Math.max(databaseTime, now)
        );
        return sample ?? (yield* unknown);
      })
    )
  );

export const assessInventory =
  (config: TeamConfig, token: Generation, hasGrants: boolean) =>
  (routes: readonly Route[]) =>
    readAvailability(config, token, hasGrants, routes).pipe(
      Effect.provide(
        PgClient.layer({
          ...postgresTransport(config.database, 1000),
          applicationName: "pool-availability",
          maxConnections: 1,
          connectTimeout: 750,
          acquireTimeout: 750,
          startupParameters: {
            default_transaction_read_only: "on",
            statement_timeout: "750",
            lock_timeout: "100",
            idle_in_transaction_session_timeout: "1000",
          },
        })
      ),
      privateSql
    );
