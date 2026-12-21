import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { privateSql } from "iii-effect-adapters/private-sql";

// A legacy database has none of these tables. A partial restore, a hidden
// table or a second schema must never look like an empty store.
export const restartTables = Effect.gen(function* locateRestartTables() {
  const sql = yield* SqlClient.SqlClient;
  // An older transaction snapshot can predate every table, even after
  // waiting for the writer that installed them. Check isolation on zero rows too.
  const [row] = yield* sql<{
    ready: boolean | null;
  }>`SELECT fresh AND complete AS ready
    FROM (SELECT count(*) AS found,
      current_setting('transaction_isolation') IN ('read committed','read uncommitted') AS fresh,
      count(*) = 4 AND count(DISTINCT c.relname) = 4
      AND bool_and(c.relkind = 'r' AND c.relpersistence = 'p'
        AND NOT c.relrowsecurity AND pg_catalog.pg_table_is_visible(c.oid)
        AND c.relnamespace = (SELECT relnamespace FROM pg_catalog.pg_class
          WHERE oid = pg_catalog.to_regclass('ledger_intervals'))) AS complete
      FROM pg_catalog.pg_class c
      WHERE c.relname IN ('gateway_usage_progress', 'gateway_usage_ranges',
        'gateway_usage_admissions', 'ledger_usage_losses')
        AND NOT pg_catalog.pg_is_other_temp_schema(c.relnamespace)
    ) storage WHERE found > 0 OR NOT fresh`;
  if (!row) {
    return "absent" as const;
  }
  return row.ready === true ? ("ready" as const) : ("invalid" as const);
}).pipe(privateSql);

// Called after the quarter and sweep locks, in a fresh statement. Replays
// have already been checked. A pending range may still need its admitted
// receipts, but can never be sealed. Either record alone blocks writes.
export const acceptsWrite = (bucket: number, delivery?: string) =>
  Effect.gen(function* checkRestart() {
    const state = yield* restartTables;
    if (state !== "ready") {
      return state === "absent";
    }
    const sql = yield* SqlClient.SqlClient;
    // The original tables have no opening column. Read the key from
    // each matching row so existing stores still work before provisioning.
    const rows = yield* sql<{ allowed: boolean }>`SELECT
      r.generation IS NOT NULL AND l.generation IS NOT NULL
      AND r.opening IS NOT DISTINCT FROM l.opening
      AND r.finalized_at IS NULL AND EXISTS (
        SELECT 1 FROM gateway_usage_admissions
        WHERE bucket = ${bucket} AND delivery = ${delivery ?? null}::uuid
      ) AS allowed
      FROM (SELECT generation, finalized_at, to_jsonb(g)->>'opening' AS opening
        FROM gateway_usage_ranges g
        WHERE int8range(first_bucket, through_bucket, '[]') @> ${bucket}::bigint) r
      FULL JOIN (SELECT generation, to_jsonb(s)->>'opening' AS opening
        FROM ledger_usage_losses s WHERE bucket = ${bucket}) l
        ON r.generation = l.generation`;
    return (
      rows.length === 0 || (rows.length === 1 && rows[0]?.allowed === true)
    );
  });
