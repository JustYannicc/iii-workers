import { Data, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";
import { ask, question } from "iii-effect-adapters/questions";

export class GrantsUnavailable extends Data.TaggedError("GrantsUnavailable")<{
  readonly reason: "layout" | "database";
}> {}

// A runtime that started without a grant store does not coordinate grants.
// Never let one appear under it, even outside the search path: run on
// readiness and under the routing lock before admission. A restart takes
// the new store up.
export const noGrantStore = question(
  (sql) => sql`SELECT EXISTS(
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.relname IN ('watch_grant_attempts', 'watch_grant_decisions', 'watch_grant_feed')
      AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)
  ) AS found`,
  Schema.Struct({ found: Schema.Boolean }),
  ([row]) =>
    row?.found === false
      ? Effect.void
      : Effect.fail(new GrantsUnavailable({ reason: "layout" }))
);
export const requireNoGrantStore = ask(noGrantStore).pipe(
  privateSql,
  Effect.mapError((failure) =>
    failure instanceof GrantsUnavailable
      ? failure
      : new GrantsUnavailable({ reason: "database" })
  )
);

/**
 * Whether this pool has a grant store. Any grant table in any schema but the
 * route state's counts, so does one in this session's own temporary schema.
 * One outside the route state's schema (or, before the route state exists,
 * outside the schema it will be created in) refuses: the migration would
 * create a second, empty store beside the route state, and attempts the
 * other one still holds would stop keeping their accounts out. A partial
 * store without attempts has the same problem. Older stores without a
 * feed still have attempts and can be upgraded.
 */
export const findGrantStore = Effect.gen(function* locateGrantStore() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{
    found: boolean;
    attempts: boolean;
    elsewhere: boolean;
  }>`SELECT
    COUNT(*) > 0 AS found,
    COUNT(*) FILTER (WHERE c.relname = 'watch_grant_attempts'
      AND c.relkind IN ('r','p')) = 1 AS attempts,
    COUNT(*) FILTER (WHERE c.relnamespace IS DISTINCT FROM home.oid) > 0 AS elsewhere
    FROM pg_catalog.pg_class c
    CROSS JOIN (SELECT COALESCE(
      (SELECT r.relnamespace FROM pg_catalog.pg_class r
        WHERE r.oid = pg_catalog.to_regclass('gateway_route_state')),
      (SELECT n.oid FROM pg_catalog.pg_namespace n
        WHERE n.nspname = pg_catalog.current_schema())) AS oid) home
    WHERE c.relname IN ('watch_grant_attempts', 'watch_grant_decisions', 'watch_grant_feed')
      AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)`;
  if (row?.elsewhere !== false || (row.found && !row.attempts)) {
    return yield* Effect.fail(new GrantsUnavailable({ reason: "layout" }));
  }
  return row.found;
}).pipe(
  privateSql,
  Effect.mapError((failure) =>
    failure instanceof GrantsUnavailable
      ? failure
      : new GrantsUnavailable({ reason: "database" })
  )
);

// A feed mark means a router has already read both stores. The journal
// is shared by all pools in the schema. Never bootstrap an empty replacement
// under another pool's old grant feed, even on the first start of this pool.
export const requirePriorJournal = Effect.gen(function* checkJournal() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ ready: boolean }>`SELECT
    (NOT pg_catalog.row_security_active('watch_grant_feed')
      AND NOT EXISTS (SELECT 1 FROM watch_grant_feed))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_class j
      JOIN pg_catalog.pg_class f ON f.relnamespace = j.relnamespace
      WHERE f.oid = pg_catalog.to_regclass('watch_grant_feed')
        AND j.relname = 'pool_account_audit' AND j.relkind IN ('r','p')) AS ready`;
  if (row?.ready !== true) {
    return yield* Effect.fail(new GrantsUnavailable({ reason: "layout" }));
  }
});
