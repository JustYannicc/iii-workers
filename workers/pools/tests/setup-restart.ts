import assert from "node:assert/strict";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { lockCreation } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";

import { claimWriter } from "../../gateway/src/team/usage-progress.ts";
import type { prepare } from "./setup-logins.ts";

export const checkRestartGrants = async ({
  query,
}: Awaited<ReturnType<typeof prepare>>) => {
  const claim = await query(
    "pool_owner",
    `SELECT tableowner AS owner,
      has_table_privilege('pool_writer', 'public.gateway_usage_writer', 'SELECT')
        AND has_table_privilege('pool_writer', 'public.gateway_usage_writer', 'INSERT')
        AND has_column_privilege('pool_writer', 'public.gateway_usage_writer',
          'generation', 'UPDATE')
        AND NOT has_column_privilege('pool_writer', 'public.gateway_usage_writer',
          'pool', 'UPDATE')
        AND NOT has_table_privilege('pool_writer', 'public.gateway_usage_writer', 'DELETE')
        AS writer_limited,
      has_column_privilege('pool_ledger', 'public.gateway_usage_writer',
        'generation', 'SELECT')
        AND NOT has_table_privilege('pool_ledger', 'public.gateway_usage_writer', 'SELECT')
        AND NOT has_any_column_privilege('pool_ledger', 'public.gateway_usage_writer',
          'INSERT,UPDATE,REFERENCES')
        AND NOT has_column_privilege('pool_ledger', 'public.gateway_usage_writer',
          'singleton', 'SELECT')
        AND NOT has_column_privilege('pool_ledger', 'public.gateway_usage_writer',
          'pool', 'SELECT') AS ledger_limited
    FROM pg_tables WHERE schemaname='public' AND tablename='gateway_usage_writer'`
  );
  assert.deepEqual(claim, [
    { owner: "pool_owner", writer_limited: true, ledger_limited: true },
  ]);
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

type SetupCommand = (
  role: string,
  action: string,
  success?: boolean,
  prefix?: string,
  expectedOutput?: string
) => void;

export const checkLegacyRestartClaim = async (
  { query }: Awaited<ReturnType<typeof prepare>>,
  command: SetupCommand,
  checkReader: () => Promise<void>,
  administrator: string
) => {
  await query(
    administrator,
    "ALTER TABLE gateway_usage_writer OWNER TO pool_writer",
    "managed"
  );
  await query(
    administrator,
    "REVOKE SELECT(generation) ON gateway_usage_writer FROM pool_ledger",
    "managed"
  );
  command(
    "pool_owner",
    "init",
    false,
    "Run grant-restart-coverage as pool_writer, then rerun init.\n"
  );
  command(
    "pool_writer",
    "grant-restart-coverage",
    true,
    "",
    "grant-restart-coverage complete\n"
  );
  command("pool_owner", "init");
  await checkReader();
  await query(
    "pool_writer",
    "GRANT UPDATE(generation) ON gateway_usage_writer TO pool_ledger"
  );
  command(
    "pool_owner",
    "init",
    false,
    "Remove excessive pool_ledger privileges on public.gateway_usage_writer before rerunning init.\n"
  );
  await query(
    "pool_writer",
    "REVOKE UPDATE(generation) ON gateway_usage_writer FROM pool_ledger"
  );
  await query(
    "pool_writer",
    "GRANT SELECT ON gateway_usage_writer TO pool_ledger"
  );
  command(
    "pool_owner",
    "init",
    false,
    "Remove excessive pool_ledger privileges on public.gateway_usage_writer before rerunning init.\n"
  );
  await query(
    "pool_writer",
    "REVOKE SELECT ON gateway_usage_writer FROM pool_ledger"
  );
  await query(
    "pool_writer",
    "GRANT SELECT(generation) ON gateway_usage_writer TO pool_ledger"
  );
  command("pool_owner", "init");
};

export const checkWriterClaimWithoutCreate = async (
  { query, run }: Awaited<ReturnType<typeof prepare>>,
  token: Generation
) => {
  await query("pool_owner", "REVOKE CREATE ON SCHEMA public FROM pool_writer");
  const next = { ...token, generation: token.generation + 1 };
  const probe = SqlClient.SqlClient.use((sql) =>
    sql.withTransaction(
      Effect.gen(function* probeExistingClaim() {
        yield* lockCreation(
          "ledger_rates",
          "ledger_attempts",
          "ledger_attempt_bucket",
          "ledger_intervals",
          "ledger_tool_weeks",
          "gateway_usage_writer",
          "gateway_outbox",
          "gateway_pending"
        );
        const previous = yield* claimWriter(next);
        assert.equal(previous, token.generation);
        return yield* Effect.fail("rollback_claim_probe");
      })
    )
  );
  assert.equal(
    await run("pool_writer", Effect.flip(probe)),
    "rollback_claim_probe"
  );
  assert.deepEqual(
    await query(
      "pool_owner",
      "SELECT generation::float8 FROM gateway_usage_writer"
    ),
    [{ generation: token.generation }]
  );
  await query("pool_owner", "GRANT CREATE ON SCHEMA public TO pool_writer");
};
