import { Data, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

class GrantsUnavailable extends Data.TaggedError("GrantsUnavailable") {}

// This runtime has no grant coordinator. Never take over a store that
// could hold unresolved provider work, even outside the search path.
// Run on recovery, readiness and under the routing lock before admission.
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
