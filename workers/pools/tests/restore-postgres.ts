import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PgClient } from "@effect/sql-pg";
import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { startCluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import type { Cluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import { startSource } from "./restore-source.ts";
import { passwords, prepare } from "./setup-logins.ts";

const dir = mkdtempSync(path.join(tmpdir(), "restore-"));
const file = (name: string) => path.join(dir, name);
const save = (name: string, value: string | Buffer) => {
  writeFileSync(file(name), value, { mode: 0o600 });
};
const readerPassword = randomBytes(32).toString("hex");
const policyKey = (name: string) => {
  const keys = generateKeyPairSync("ed25519");
  save(name, keys.privateKey.export({ format: "der", type: "pkcs8" }));
  return keys.publicKey.export({ format: "der", type: "spki" }).toString("hex");
};
const keys = {
  accessKey: policyKey("ACCESS"),
  telemetryKey: policyKey("TELEMETRY"),
  manifestKey: policyKey("MANIFEST"),
};
const quarter = 900_000;
const drill = async (cluster: Cluster) => {
  await using cleanup = new AsyncDisposableStack();
  const db = await prepare(
    cluster.port,
    "proof",
    cluster.password,
    dir,
    cleanup
  );
  const query = async (database: string, text: string, role = "proof") => {
    const layer = PgClient.layer({
      host: "127.0.0.1",
      port: cluster.port,
      username: role,
      password: Redacted.make(
        role === "proof" ? cluster.password : readerPassword
      ),
      database,
      maxConnections: 1,
    });
    return await Effect.runPromise(
      SqlClient.SqlClient.use((sql) => sql.unsafe(text)).pipe(
        Effect.provide(layer)
      )
    );
  };
  const admin = async (sql: string) => await query("postgres", sql);
  const source = async (sql: string) => await query("managed", sql);
  const stop = await startSource(dir, db);
  await db.query(
    "pool_writer",
    `CREATE TABLE pool_tool_weeks (
    pool text NOT NULL, week text NOT NULL, payload text NOT NULL, PRIMARY KEY(pool,week))`
  );
  await db.query(
    "pool_writer",
    "CREATE TABLE pool_tool_calendar(pool text PRIMARY KEY, week text NOT NULL)"
  );
  await source(`INSERT INTO pool_tool_calendar VALUES ('example',
    (date_trunc('week',clock_timestamp() AT TIME ZONE 'UTC')::date+7)::text)`);
  await db.run(
    "proof",
    Effect.gen(function* createReader() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET log_statement='none'`;
      yield* sql`SET log_min_error_statement='panic'`;
      yield* sql.unsafe(
        `CREATE ROLE pool_restore NOLOGIN PASSWORD '${readerPassword}'`
      );
    })
  );
  const grant = readFileSync(
    new URL(
      "../../../packages/pool-restore/examples/reader.sql",
      import.meta.url
    ),
    "utf-8"
  );
  await source(
    grant.slice(grant.indexOf("DO $reader$"), grant.indexOf("COMMIT;"))
  );
  await assert.rejects(query("managed", "SELECT 1", "pool_restore"));
  await admin(
    readFileSync(
      new URL(
        "../../../packages/pool-restore/examples/enable-reader.sql",
        import.meta.url
      ),
      "utf-8"
    )
  );
  await assert.rejects(
    query("managed", "DELETE FROM pool_leases", "pool_restore")
  );
  await assert.rejects(
    query(
      "managed",
      "UPDATE pool_access.access_directory SET document=''",
      "pool_restore"
    )
  );
  await assert.rejects(
    query("managed", "CREATE TABLE public.writable(id int)", "pool_restore")
  );
  await assert.rejects(
    db.query("pool_watch", "SELECT * FROM pool_access.access_directory")
  );
  await assert.rejects(
    db.query("pool_writer", "SELECT * FROM watch_grant_decisions")
  );
  let fencedAtMs = Date.now();
  const end = Math.floor(fencedAtMs / quarter) * quarter;
  const firstBucket = end - quarter;
  await source(
    `INSERT INTO ledger_intervals VALUES (${firstBucket},'{}','[]')`
  );
  save(
    "POLICY",
    JSON.stringify({
      ...keys,
      maxAgeMs: 600_000,
      coverage: { pool: "example", firstBucket, intervalDays: 181 },
    })
  );
  const run = (operation: string, database: string, expected?: string) => {
    save(
      "FENCE",
      JSON.stringify({ database, fencedAtMs, isolated: true, operation })
    );
    save(
      "dsn",
      `postgresql://pool_restore:${readerPassword}@127.0.0.1:${cluster.port}/${database}`
    );
    const inputs = [
      "FENCE",
      "POLICY",
      "EVIDENCE",
      ...(operation === "capture"
        ? ["ACCESS", "TELEMETRY", "MANIFEST", "TRANSFER"]
        : ["PIN"]),
    ];
    const result = spawnSync(
      process.execPath,
      [path.join(import.meta.dirname, "../src/restore/command.ts"), operation],
      {
        env: {
          POOL_DATABASE_URL_FILE: file("dsn"),
          ...Object.fromEntries(
            inputs.map((name) => [`POOL_RESTORE_${name}_FILE`, file(name)])
          ),
        },
        encoding: "utf-8",
        timeout: 30_000,
      }
    );
    assert.equal(
      result.status,
      expected === undefined ? 0 : 1,
      `${operation} unexpected status, expected ${expected ?? "match"}`
    );
    if (expected === undefined) {
      assert.equal(result.stderr, "");
      if (operation === "capture") {
        assert.equal(result.stdout, "captured\n");
        assert.equal(statSync(file("EVIDENCE")).mode % 0o1000, 0o600);
        assert.equal(statSync(file("TRANSFER")).mode % 0o1000, 0o600);
        const transfer = readFileSync(file("TRANSFER"), "utf-8");
        assert.ok(/^[a-f0-9]{64}$/u.test(transfer));
        save("PIN", transfer);
        rmSync(file("TRANSFER"));
      } else {
        assert.equal(
          result.stdout,
          operation === "check"
            ? "managed evidence_matches\n"
            : "telemetry evidence_matches\n"
        );
      }
    } else {
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `hold ${expected}\n`);
    }
    console.log(operation, expected ?? "passed");
  };
  run("capture", "managed", "missing_or_live_lease");
  await stop();
  fencedAtMs = Date.now();
  await db.run(
    "pool_writer",
    Effect.gen(function* connectedWriter() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SELECT 1`;
      run("capture", "managed", "database_not_isolated");
    })
  );
  await source("UPDATE watch_grant_attempts SET updated_at=9000000000000");
  run("capture", "managed", "after_cutoff");
  await source("UPDATE watch_grant_attempts SET updated_at=1");
  await source(
    "INSERT INTO pool_account_audit(id,pool,generation,account,operation,started_at) VALUES (gen_random_uuid(),'example',1,'test','refresh',clock_timestamp()+interval '1 hour')"
  );
  run("capture", "managed", "after_cutoff");
  await source("DELETE FROM pool_account_audit");
  await source(`UPDATE gateway_route_state SET body=jsonb_set(body::jsonb,'{settled}',
    '[{"meter":null,"metered":false,"unit":"tokens","bucket":"test","amount":1,
       "provider":"test","observedAt":1,"settledAt":9000000000000,"resetAt":9000000000001}]')::text`);
  run("capture", "managed", "after_cutoff");
  await source(
    `UPDATE gateway_route_state SET body=jsonb_set(body::jsonb,'{settled,0,settledAt}','2')::text`
  );
  await source(
    `INSERT INTO watch_readings VALUES (1,'{"at":1,"routes":[{"observedAt":9000000000000}]}','fixture')`
  );
  run("capture", "managed", "after_cutoff");
  await source("DELETE FROM watch_readings");
  await source(`INSERT INTO pool_tool_weeks SELECT pool,week,
    jsonb_build_object('version',2,'report',jsonb_build_object('week',week))::text FROM pool_tool_calendar`);
  run("capture", "managed", "after_cutoff");
  await source("DELETE FROM pool_tool_weeks");
  await source(`INSERT INTO ledger_tool_weeks SELECT (week::date-21)::text,'{}',
    extract(epoch FROM (week::date-13)::timestamp)*1000-1 FROM pool_tool_calendar`);
  run("capture", "managed", "incomplete_read");
  await source("DELETE FROM ledger_tool_weeks");
  fencedAtMs = Date.now();
  run("capture", "managed");
  const clone = async () => {
    await admin("DROP DATABASE IF EXISTS restored");
    await admin("CREATE DATABASE restored TEMPLATE managed OWNER pool_owner");
    await admin("REVOKE ALL ON DATABASE restored FROM PUBLIC");
    await admin("GRANT CONNECT ON DATABASE restored TO pool_restore");
  };
  cleanup.defer(async () => {
    await admin("DROP DATABASE IF EXISTS restored WITH (FORCE)");
  });
  const target = async (sql: string) => await query("restored", sql);
  await clone();
  run("check", "restored");
  run("check-telemetry", "restored", "lease_present");
  const pin = readFileSync(file("PIN"));
  rmSync(file("PIN"));
  run("check", "restored", "untrusted_cutoff");
  save("PIN", "b".repeat(64));
  run("check", "restored", "untrusted_cutoff");
  save("PIN", pin);
  const original = readFileSync(file("EVIDENCE"), "utf-8");
  save(
    "EVIDENCE",
    original.replace(
      '"public.pool_admin_audit":null',
      `"public.pool_admin_audit":"${"a".repeat(64)}"`
    )
  );
  run("check", "restored", "untrusted_cutoff");
  save("EVIDENCE", original);
  const cases = [
    ["DROP TABLE ledger_rates", "missing_table"],
    ["UPDATE gateway_route_state SET body='invalid'", "incomplete_read"],
    ["TRUNCATE watch_grant_attempts", "managed_content_changed"],
    [
      "UPDATE gateway_route_state SET body=jsonb_set(body::jsonb,'{revision}','2')::text",
      "managed_content_changed",
    ],
    ["UPDATE pool_access.access_audit SET at_ms=9000000000000", "after_cutoff"],
    [
      "DROP TABLE watch_grant_attempts,watch_grant_decisions,watch_grant_feed",
      "missing_table",
    ],
    ["DROP TABLE pool_leases CASCADE", "missing_table"],
    [
      "GRANT UPDATE(generation) ON pool_leases TO pool_restore",
      "unsafe_reader_or_database",
    ],
    [
      "CREATE TABLE pool_admin_audit(id int)",
      "unexpected_table_or_permissions",
    ],
  ] as const;
  await Effect.runPromise(
    Effect.forEach(
      cases,
      ([sql, reason]) =>
        Effect.promise(async () => {
          await target(sql);
          run("check", "restored", reason);
          await clone();
        }),
      { concurrency: 1, discard: true }
    )
  );
  await target("DROP SCHEMA pool_access,pool_watch CASCADE");
  await target(`DO $$ DECLARE item record; BEGIN
    FOR item IN SELECT tablename FROM pg_tables WHERE schemaname='public'
      AND tablename NOT IN ('gateway_outbox','ledger_rates','ledger_intervals','ledger_attempts')
    LOOP EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE',item.tablename); END LOOP;
    END $$`);
  run("check-telemetry", "restored");
  await target("CREATE TABLE pool_leases(id integer)");
  run("check-telemetry", "restored", "lease_present");
  await clone();
  await target("CREATE TABLE pool_admin_audit(at timestamptz)");
  await target("ALTER TABLE pool_admin_audit OWNER TO pool_writer");
  await target("GRANT SELECT ON pool_admin_audit TO pool_restore");
  run("check", "restored", "managed_content_changed");
  await source(
    `INSERT INTO gateway_usage_progress VALUES (true,1,${firstBucket},${end})`
  );
  run("capture", "managed", "coverage_policy");
  save(
    "POLICY",
    JSON.stringify({
      ...keys,
      maxAgeMs: 600_000,
      coverage: {
        pool: "example",
        firstBucket,
        intervalDays: 181,
        toolWeeks: true,
        restartFrom: firstBucket,
      },
    })
  );
  await source(`INSERT INTO pool_tool_weeks SELECT pool,(week::date-21)::text,
    jsonb_build_object('version',2,'report',jsonb_build_object('week',(week::date-21)::text))::text
    FROM pool_tool_calendar`);
  rmSync(file("EVIDENCE"));
  fencedAtMs = Date.now();
  await source(
    `UPDATE gateway_usage_progress SET next_bucket=${Math.floor(fencedAtMs / quarter) * quarter}`
  );
  await source(
    `INSERT INTO ledger_intervals SELECT at_ms,'{}','[]' FROM generate_series(${end}::bigint,${fencedAtMs - quarter},${quarter}) at_ms`
  );
  run("capture", "managed");
  await clone();
  run("check", "restored");
  await target("DROP TABLE pool_tool_weeks");
  run("check", "restored", "managed_content_changed");
  await clone();
  await target("DROP TABLE ledger_tool_weeks");
  run("check", "restored", "missing_table");
  await admin("ALTER ROLE pool_restore NOLOGIN");
  await assert.rejects(query("managed", "SELECT 1", "pool_restore"));
  for (const pass of [readerPassword, ...passwords.values()]) {
    assert.equal(cluster.log().includes(pass), false);
  }
};
try {
  const pgBin = process.env.MANAGED_PG_BIN;
  assert.ok(pgBin !== undefined && path.isAbsolute(pgBin));
  const cluster = await startCluster({
    pgBin,
    dataDir: file("data"),
    logFile: file("log"),
  });
  try {
    assert.match(cluster.version, / 18\./u);
    await drill(cluster);
  } finally {
    cluster.stop();
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
