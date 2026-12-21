import { Data, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

class GrantsUnavailable extends Data.TaggedError("GrantsUnavailable") {}

// A runtime that started without a grant store does not coordinate grants.
// Never let one appear under it, even outside the search path: run on
// readiness and under the routing lock before admission. A restart takes
// the new store up.
export const requireNoGrantStore = Effect.gen(function* checkGrantStore() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ found: boolean }>`SELECT EXISTS(
    SELECT 1 FROM pg_catalog.pg_class c
    WHERE c.relname IN ('watch_grant_attempts', 'watch_grant_decisions')
      AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)
  ) AS found`;
  if (row?.found !== false) {
    return yield* Effect.fail(new GrantsUnavailable());
  }
}).pipe(
  privateSql,
  Effect.mapError(() => new GrantsUnavailable())
);

/**
 * Whether this pool has a grant store. Any grant table in any schema but the
 * route state's counts, so does one in this session's own temporary schema.
 * One outside the route state's schema (or, before the route state exists,
 * outside the schema it will be created in) refuses: the migration would
 * create a second, empty store beside the route state, and attempts the
 * other one still holds would stop keeping their accounts out.
 */
export const findGrantStore = Effect.gen(function* locateGrantStore() {
  const sql = yield* SqlClient.SqlClient;
  const [row] = yield* sql<{ found: boolean; elsewhere: boolean }>`SELECT
    COUNT(*) > 0 AS found,
    COUNT(*) FILTER (WHERE c.relnamespace IS DISTINCT FROM home.oid) > 0 AS elsewhere
    FROM pg_catalog.pg_class c
    CROSS JOIN (SELECT COALESCE(
      (SELECT r.relnamespace FROM pg_catalog.pg_class r
        WHERE r.oid = pg_catalog.to_regclass('gateway_route_state')),
      (SELECT n.oid FROM pg_catalog.pg_namespace n
        WHERE n.nspname = pg_catalog.current_schema())) AS oid) home
    WHERE c.relname IN ('watch_grant_attempts', 'watch_grant_decisions', 'watch_grant_feed')
      AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)`;
  if (row?.elsewhere !== false) {
    return yield* Effect.fail(new GrantsUnavailable());
  }
  return row.found;
}).pipe(
  privateSql,
  Effect.mapError(() => new GrantsUnavailable())
);
