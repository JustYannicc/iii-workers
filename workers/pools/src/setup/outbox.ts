// Check the actual login paths before either producer starts. Never print
// database names or arbitrary schema, view, connection or error text.
import { randomInt } from "node:crypto";

import { PgClient } from "@effect/sql-pg";
import { Effect, Exit } from "effect";
import type { Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { managedSession } from "iii-effect-adapters/managed-postgres";

import { accessAddress, address } from "./address.ts";

const connection = (url: Redacted.Redacted, budgetMs: number) =>
  managedSession(PgClient, budgetMs, {
    url,
    connectTimeout: "5 seconds",
    startupParameters: {
      statement_timeout: "5000",
      idle_in_transaction_session_timeout: "15000",
    },
  });

const table = "public.events_admin_outbox";
const view = "pool_access.events_admin_outbox";

interface Identity {
  name: string;
  base: string;
  oid: string;
  valid: boolean;
  definition: string | null;
  pid: number;
}

const identify = (
  sql: SqlClient.SqlClient,
  role: "pool_writer" | "pool_access"
) =>
  Effect.gen(function* resolveOutbox() {
    // Resolve before changing the path. Qualify all names when deparsing
    // so the view check is independent of which tables its caller sees.
    const [path] = yield* sql<{ oid: string; expected: boolean }>`SELECT
      pg_catalog.to_regclass('events_admin_outbox')::oid::text AS oid,
      current_user=${role} AND session_user=current_user
      AND pg_catalog.current_setting('search_path')='"$user", public'
      AND pg_catalog.has_column_privilege(pg_catalog.to_regclass('events_admin_outbox'),'operation','INSERT')
      AND pg_catalog.has_column_privilege(pg_catalog.to_regclass('events_admin_outbox'),'outcome','INSERT') AS expected`;
    yield* sql`SET LOCAL search_path=pg_catalog`;
    const [row] = yield* sql<Identity>`SELECT
      n.nspname || '.' || r.relname AS name,
      bn.nspname || '.' || b.relname AS base,
      b.oid::text AS oid, pg_backend_pid() AS pid,
      CASE WHEN r.relkind='v' THEN pg_get_viewdef(r.oid,false) END AS definition,
      r.relowner=d.datdba AND b.relowner=d.datdba
      AND b.relkind='r' AND b.relpersistence='p' AND NOT b.relrowsecurity
      AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid IN (r.oid,b.oid))
      AND NOT EXISTS (SELECT FROM pg_rewrite WHERE ev_class IN (r.oid,b.oid)
        AND NOT (ev_class=r.oid AND rulename='_RETURN' AND ev_type='1' AND is_instead))
      AND (r.relkind='r' OR (r.relkind='v' AND r.reloptions IS NULL AND
        (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
          WHERE attrelid=r.oid AND attnum>0 AND NOT attisdropped)=ARRAY['operation','outcome']))
      AS valid
      FROM pg_class r JOIN pg_namespace n ON n.oid=r.relnamespace
      JOIN pg_class b ON b.oid=CASE WHEN r.relkind='v' THEN (
        SELECT DISTINCT dep.refobjid FROM pg_rewrite rule JOIN pg_depend dep
          ON dep.classid='pg_rewrite'::regclass AND dep.objid=rule.oid
          AND dep.refclassid='pg_class'::regclass AND dep.refobjid<>r.oid
        WHERE rule.ev_class=r.oid AND rule.rulename='_RETURN'
      ) ELSE r.oid END
      JOIN pg_namespace bn ON bn.oid=b.relnamespace
      JOIN pg_database d ON d.datname=current_database()
      WHERE r.oid=${path?.oid ?? null}::oid`;
    if (!row) {
      return;
    }
    const definition = row.definition?.replaceAll(/\s+/gu, " ").trim();
    const expectedRelation =
      role === "pool_writer"
        ? row.name === table && row.definition === null
        : row.name === view &&
          definition ===
            "SELECT operation, outcome FROM public.events_admin_outbox;";
    return {
      ...row,
      valid:
        path?.expected === true &&
        row.valid &&
        row.base === table &&
        expectedRelation,
    };
  });

const describe = (row: Identity | undefined) => {
  if (!row) {
    return "unresolved";
  }
  const resolved =
    row.name === table || row.name === view ? row.name : "unexpected schema";
  const target = row.base === table ? table : "unexpected base";
  return `${resolved} -> ${target} (${row.valid ? "verified" : "invalid"})`;
};

const verify = () => {
  // The second login opens inside the first transaction. Leave two seconds
  // of the launcher's 20 s for startup and returning the result.
  const writer = connection(
    address(process.env.POOL_DATABASE_URL_FILE),
    13_000
  );
  const access = connection(
    accessAddress(process.env.ACCESS_CONFIG_FILE),
    7000
  );
  const a = randomInt(1, 2_147_483_647);
  const b = randomInt(1, 2_147_483_647);
  return SqlClient.SqlClient.use((first) =>
    first.withTransaction(
      Effect.gen(function* compare() {
        const left = yield* identify(first, "pool_writer");
        // Identical names and OIDs are possible in separate clusters. Verify
        // the writer's fresh transaction lock in the second login's database.
        yield* first`SELECT pg_advisory_xact_lock(${a}::int,${b}::int)`;
        return yield* SqlClient.SqlClient.use((second) =>
          second.withTransaction(
            Effect.gen(function* verifyAccess() {
              const right = yield* identify(second, "pool_access");
              const [lock] = yield* second<{ shared: boolean }>`SELECT EXISTS(
            SELECT FROM pg_locks WHERE locktype='advisory' AND granted AND mode='ExclusiveLock'
            AND pid=${left?.pid ?? -1} AND classid=${a}::oid AND objid=${b}::oid AND objsubid=2
            AND database=(SELECT oid FROM pg_database WHERE datname=current_database())) AS shared`;
              return { left, right, shared: lock?.shared === true };
            })
          )
        ).pipe(Effect.provide(access, { local: true }));
      })
    )
  ).pipe(Effect.provide(writer));
};

const main = async () => {
  if (process.argv.length !== 2) {
    return false;
  }
  const result = await Effect.runPromiseExit(verify());
  if (Exit.isFailure(result)) {
    return false;
  }
  const { left, right, shared } = result.value;
  if (
    left?.valid === true &&
    right?.valid === true &&
    shared &&
    left.oid === right.oid
  ) {
    return true;
  }
  console.error(
    `pool_writer resolved ${describe(left)}. pool_access resolved ${describe(right)}. Shared database ${shared ? "yes" : "no"}.`
  );
  return false;
};

if (await main().catch(() => false)) {
  console.log("Both logins reach public.events_admin_outbox.");
} else {
  console.error(
    "Audit outbox check failed. Check the pool_writer and pool_access files, grants and search paths. Keep workers stopped."
  );
  process.exitCode = 1;
}
