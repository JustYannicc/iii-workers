import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { sweep } from "../../ledger/src/maintenance.ts";

const roles = [
  "pool_owner",
  "pool_writer",
  "pool_access",
  "pool_watch",
  "pool_ledger",
  "pool_tools",
  "pool_sampler",
];
export const passwords = new Map(
  roles.map((name) => [name, randomBytes(24).toString("hex")])
);

export const prepare = async (
  port: number,
  username: string,
  password: string,
  dir: string,
  cleanup: AsyncDisposableStack
) => {
  const connect = (role: string, database: string) =>
    PgClient.layer({
      host: "127.0.0.1",
      port,
      username: role,
      password: Redacted.make(passwords.get(role) ?? password),
      database,
      maxConnections: 1,
    });
  const run = async <A, E>(
    role: string,
    effect: Effect.Effect<A, E, SqlClient.SqlClient>,
    database = role === username ? "postgres" : "managed"
  ) =>
    await Effect.runPromise(
      effect.pipe(Effect.provide(connect(role, database)))
    );
  const query = async <A extends object = object>(
    role: string,
    text: string,
    database = role === username ? "postgres" : "managed"
  ) =>
    await run(
      role,
      SqlClient.SqlClient.use((sql) => sql.unsafe<A>(text)),
      database
    );
  const created: string[] = [];
  cleanup.defer(async () => {
    await Promise.all(
      created.map(async (role) => await query(username, `DROP ROLE ${role}`))
    );
  });
  await run(
    username,
    Effect.gen(function* prepareLogins() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET log_statement = 'none'`;
      yield* sql`SET log_min_error_statement = 'panic'`;
      for (const [role, pass] of passwords) {
        yield* sql.unsafe(`CREATE ROLE ${role} LOGIN PASSWORD '${pass}'`);
        created.push(role);
        writeFileSync(
          path.join(dir, role),
          `postgresql://${role}:${pass}@127.0.0.1:${port}/managed`,
          { mode: 0o600 }
        );
      }
      // The one statement database.md asks of an administrator who is no
      // superuser. A superuser needs none of it.
      const [login] = yield* sql<{ superuser: boolean }>`SELECT
        rolsuper AS superuser FROM pg_roles WHERE rolname=current_user`;
      if (login?.superuser === false) {
        yield* sql.unsafe(
          `GRANT ${roles.join(", ")} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE`
        );
      }
      yield* sql`CREATE DATABASE managed OWNER pool_owner`;
      cleanup.defer(async () => {
        await query(username, "DROP DATABASE managed WITH (FORCE)");
      });
    })
  );
  return { query, run };
};

export const checkUsageRetention = async ({
  query,
  run,
}: Awaited<ReturnType<typeof prepare>>) => {
  const grants = await query(
    "pool_owner",
    `SELECT count(*)::int AS tables,
      bool_and(has_table_privilege('pool_ledger', oid, 'SELECT')
        AND has_table_privilege('pool_ledger', oid, 'DELETE')
        AND NOT has_table_privilege('pool_ledger', oid, 'INSERT')
        AND NOT has_table_privilege('pool_ledger', oid, 'UPDATE')) AS limited,
      has_table_privilege('pool_ledger', 'public.gateway_usage_progress', 'SELECT')
        AND NOT has_table_privilege('pool_ledger', 'public.gateway_usage_progress', 'INSERT')
        AND NOT has_table_privilege('pool_ledger', 'public.gateway_usage_progress', 'UPDATE')
        AND NOT has_table_privilege('pool_ledger', 'public.gateway_usage_progress', 'DELETE') AS progress_read_only
    FROM pg_class WHERE relnamespace='public'::regnamespace AND relname IN
      ('gateway_usage_admissions','gateway_usage_ranges','ledger_usage_losses')`
  );
  assert.deepEqual(grants, [
    { tables: 3, limited: true, progress_read_only: true },
  ]);
  await assert.rejects(
    query(
      "pool_ledger",
      "INSERT INTO gateway_usage_admissions(delivery,bucket) VALUES ('00000000-0000-0000-0000-000000000001',0)"
    )
  );
  await assert.rejects(
    query(
      "pool_ledger",
      "UPDATE gateway_usage_ranges SET through_bucket=0 WHERE false"
    )
  );
  await query("pool_ledger", "SELECT generation FROM gateway_usage_progress");
  await assert.rejects(
    query("pool_ledger", "UPDATE gateway_usage_progress SET generation=2")
  );

  const day = 86_400_000;
  const quarter = 900_000;
  const nowRows = await query(
    "pool_owner",
    "SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS millis"
  );
  const [clock] = nowRows;
  assert.ok(clock && "millis" in clock);
  const now = Number(clock.millis);
  assert.ok(Number.isSafeInteger(now));
  const bucket = (days: number) =>
    Math.floor((now - days * day) / quarter) * quarter;
  const pendingFirst = bucket(31);
  const pendingThrough = pendingFirst + quarter;
  const recentBucket = bucket(90);
  const expiredBucket = bucket(182);
  const pendingGeneration = 8_100_001;
  const recentGeneration = 8_100_002;
  const expiredGeneration = 8_100_003;
  const deliveryId = randomUUID();
  await query(
    "pool_owner",
    `INSERT INTO gateway_usage_ranges(generation,first_bucket,through_bucket)
      VALUES (${pendingGeneration},${pendingFirst},${pendingThrough})`
  );
  await query(
    "pool_owner",
    `INSERT INTO ledger_usage_losses(bucket,generation) VALUES
      (${pendingFirst},${pendingGeneration}),(${pendingThrough},${pendingGeneration})`
  );
  await query(
    "pool_owner",
    `INSERT INTO gateway_usage_admissions(delivery,bucket) VALUES ('${deliveryId}',${pendingFirst})`
  );
  await query(
    "pool_owner",
    `INSERT INTO gateway_usage_ranges(generation,first_bucket,through_bucket,finalized_at)
      VALUES (${recentGeneration},${recentBucket},${recentBucket},${recentBucket + quarter}),
        (${expiredGeneration},${expiredBucket},${expiredBucket},${expiredBucket + quarter})`
  );
  await query(
    "pool_owner",
    `INSERT INTO ledger_usage_losses(bucket,generation) VALUES
      (${recentBucket},${recentGeneration}),(${expiredBucket},${expiredGeneration})`
  );
  await query(
    "pool_owner",
    `INSERT INTO ledger_attempts(delivery,bucket,turn,version,estimate,stale)
      VALUES ('${deliveryId}',${pendingFirst},'{}',NULL,NULL,false)`
  );

  await query(
    "pool_owner",
    "REVOKE DELETE ON gateway_usage_admissions FROM pool_ledger"
  );
  await assert.rejects(run("pool_ledger", sweep(181)));
  const rolledBack = await query(
    "pool_owner",
    `SELECT
      (SELECT count(*)::int FROM ledger_attempts WHERE delivery='${deliveryId}') AS attempts,
      (SELECT count(*)::int FROM ledger_usage_losses WHERE generation=${pendingGeneration}) AS pending_losses,
      (SELECT count(*)::int FROM gateway_usage_admissions WHERE delivery='${deliveryId}') AS admissions`
  );
  assert.deepEqual(rolledBack, [
    { attempts: 1, pending_losses: 2, admissions: 1 },
  ]);
  await query(
    "pool_owner",
    "GRANT DELETE ON gateway_usage_admissions TO pool_ledger"
  );

  await run("pool_ledger", sweep(181));
  await run("pool_ledger", sweep(181));
  const retained = await query(
    "pool_owner",
    `SELECT
      (SELECT count(*)::int FROM gateway_usage_ranges WHERE generation=${pendingGeneration}) AS tombstone,
      (SELECT count(*)::int FROM ledger_usage_losses WHERE generation=${pendingGeneration}) AS pending_losses,
      (SELECT count(*)::int FROM gateway_usage_admissions WHERE delivery='${deliveryId}') AS admissions,
      (SELECT count(*)::int FROM ledger_attempts WHERE delivery='${deliveryId}') AS attempts,
      (SELECT count(*)::int FROM gateway_usage_ranges WHERE generation=${recentGeneration}) AS recent_range,
      (SELECT count(*)::int FROM ledger_usage_losses WHERE generation=${recentGeneration}) AS recent_loss,
      (SELECT count(*)::int FROM gateway_usage_ranges WHERE generation=${expiredGeneration}) AS expired_range,
      (SELECT count(*)::int FROM ledger_usage_losses WHERE generation=${expiredGeneration}) AS expired_loss`
  );
  assert.deepEqual(retained, [
    {
      tombstone: 1,
      pending_losses: 0,
      admissions: 0,
      attempts: 0,
      recent_range: 1,
      recent_loss: 1,
      expired_range: 0,
      expired_loss: 0,
    },
  ]);
  await query(
    "pool_owner",
    `DELETE FROM ledger_usage_losses WHERE generation IN (${pendingGeneration},${recentGeneration},${expiredGeneration})`
  );
  await query(
    "pool_owner",
    `DELETE FROM gateway_usage_ranges WHERE generation IN (${pendingGeneration},${recentGeneration},${expiredGeneration})`
  );
  await query(
    "pool_owner",
    `DELETE FROM gateway_usage_admissions WHERE delivery='${deliveryId}'`
  );
  await query(
    "pool_owner",
    `DELETE FROM ledger_attempts WHERE delivery='${deliveryId}'`
  );
};
