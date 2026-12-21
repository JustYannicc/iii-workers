import assert from "node:assert/strict";

import type { prepare } from "./setup-logins.ts";

export const checkRestartGrants = async ({
  query,
}: Awaited<ReturnType<typeof prepare>>) => {
  const grants = await query(
    "pool_writer",
    `SELECT count(*)::int AS tables,
    bool_and(has_table_privilege(oid, 'SELECT') AND has_table_privilege(oid, 'INSERT')
      AND NOT has_table_privilege(oid, 'DELETE') AND NOT has_table_privilege(oid, 'UPDATE')) AS allowed
    FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname IN
      ('gateway_usage_progress','gateway_usage_ranges','gateway_usage_admissions','ledger_usage_losses')`
  );
  assert.deepEqual(grants, [{ tables: 4, allowed: true }]);
  await query(
    "pool_writer",
    "UPDATE gateway_usage_progress SET generation=1, next_bucket=0 WHERE false"
  );
  await query(
    "pool_writer",
    "UPDATE gateway_usage_ranges SET finalized_at=NULL WHERE false"
  );
  await assert.rejects(
    query(
      "pool_writer",
      "UPDATE gateway_usage_progress SET first_bucket=0 WHERE false"
    )
  );
  await assert.rejects(
    query(
      "pool_writer",
      "UPDATE gateway_usage_ranges SET through_bucket=0 WHERE false"
    )
  );
  await assert.rejects(
    query("pool_writer", "DELETE FROM ledger_usage_losses WHERE false")
  );
};
