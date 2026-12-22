import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import type { Generation } from "iii-effect-adapters/generation";
import type { Route } from "pool-routing";
import { observedGrantExclusions } from "watch/grants";

import { journalTable } from "../proxy/account-drain.ts";
import { decode } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import { requireNoGrantStore } from "./grant-recovery.ts";
import { teamAvailability } from "./team-availability.ts";

const unknown = Effect.fail("unverified" as const);

// A single MVCC view, never the admission transaction or the grant feed
// (which takes locks and can mark the store). Read no credential data.
export const readAvailability = (
  config: Pick<
    TeamConfig,
    "pool" | "reserve" | "inactiveAccounts" | "maxAgeMs"
  > & { readonly keyId: string },
  token: Generation,
  hasGrants: boolean,
  routes: readonly Route[]
) =>
  SqlClient.SqlClient.use((sql) =>
    sql
      .withTransaction(
        Effect.gen(function* read() {
          yield* sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
          const { table, regclass } = yield* journalTable("reserve");
          const [row] = yield* sql<{ body: string; ms: string }>`SELECT r.body,
      floor(extract(epoch FROM clock_timestamp()) * 1000)::text AS ms
      FROM gateway_route_state r JOIN pool_leases l USING (pool)
      WHERE octet_length(r.body) <= 4194304 AND r.pool = ${token.pool} AND l.owner = ${token.owner}
      AND l.generation = ${token.generation} AND l.expires_at > clock_timestamp()
      AND EXISTS (SELECT 1 FROM pg_catalog.pg_class
        WHERE oid = ${regclass} AND relkind IN ('r','p'))
      AND NOT pg_catalog.row_security_active(${regclass})
      AND NOT pg_catalog.row_security_active('gateway_route_state')`;
          if (!row || config.pool !== token.pool) {
            return yield* unknown;
          }
          const held = yield* sql<{
            account: string | null;
          }>`SELECT DISTINCT CASE WHEN octet_length(account) <= 128 THEN account END AS account FROM ${table}
      WHERE pool=${token.pool}
      AND (phase IN ('disconnecting','disconnected') OR outcome IS NULL
        OR (outcome='uncertain' AND reconciled_at IS NULL)) LIMIT 513`;
          if (held.length > 512) {
            return yield* unknown;
          }
          const blocked = new Set<string>();
          for (const { account } of held) {
            if (account === null) {
              return yield* unknown;
            }
            blocked.add(account);
          }
          if (hasGrants) {
            for (const slot of yield* observedGrantExclusions(token)) {
              blocked.add(slot);
            }
          } else {
            yield* requireNoGrantStore;
          }
          return { row, blocked };
        })
      )
      .pipe(
        Effect.flatMap(({ row, blocked }) =>
          Effect.gen(function* assess() {
            const state = yield* decode(row.body);
            if (
              state.generation !== token.generation ||
              state.keyId !== config.keyId
            ) {
              return yield* unknown;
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
      )
  );
