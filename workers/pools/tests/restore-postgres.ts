import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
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
import { acquire, release } from "iii-effect-adapters/generation";

import { accountAudit } from "../../gateway/src/proxy/account-audit.ts";
import { openOutbox } from "../../gateway/src/team/outbox.ts";
import { startCluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import type { Cluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import { inactiveSampling } from "../../watch/src/sampling-mode.ts";
import { catalog } from "../src/restore/inventory.ts";
import { layout } from "../src/restore/layout.ts";
import { writeSamplingMode } from "../src/sampling-mode.ts";
import { checkCutoffs } from "./restore-cutoffs.ts";
import { legacyEnrollment, startSource } from "./restore-source.ts";
import { writerStates } from "./restore-writer.ts";
import { passwords, prepare } from "./setup-logins.ts";
import { restartRestoredWriter } from "./setup-reader.ts";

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
  const token = await startSource(dir, db);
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
  const grants = grant.slice(
    grant.indexOf("DO $reader$"),
    grant.indexOf("COMMIT;")
  );
  const enable = readFileSync(
    new URL(
      "../../../packages/pool-restore/examples/enable-reader.sql",
      import.meta.url
    ),
    "utf-8"
  );
  let fencedAtMs = Date.now();
  const policy = (
    firstBucket: number,
    restartFrom?: number,
    toolWeeks?: true
  ) => {
    save(
      "POLICY",
      JSON.stringify({
        ...keys,
        maxAgeMs: 600_000,
        coverage: {
          pool: "example",
          firstBucket,
          intervalDays: 181,
          restartFrom,
          toolWeeks,
        },
      })
    );
  };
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
      assert.equal(result.stderr.includes("private_marker"), false);
      assert.equal(result.stderr, `hold ${expected}\n`);
    }
    console.log(operation, expected ?? "passed");
  };
  await writerStates({
    db,
    token,
    admin,
    query,
    grants,
    enable,
    run,
    policy,
    clear: () => {
      rmSync(file("EVIDENCE"), { force: true });
    },
    fence: fencedAtMs,
  });
  await db.run("pool_writer", openOutbox(token, true));
  // No writer of this release creates the table of clean stops. A copy with a
  // stop still open has to pass as well.
  await db.query(
    "pool_writer",
    `CREATE TABLE gateway_usage_stops (
      pool text NOT NULL, generation bigint NOT NULL, next_bucket bigint NOT NULL,
      closed_at bigint NOT NULL, settled_at bigint NOT NULL, resumed_at bigint,
      PRIMARY KEY (pool, generation))`
  );
  await db.query(
    "pool_writer",
    "INSERT INTO gateway_usage_stops VALUES ('example',1,0,1,2,NULL)"
  );
  // Includes the collector, takeover and admin tables, created by their
  // real writers. Every column needs a rule even on an empty table.
  const installed = await db.run("pool_owner", catalog);
  assert.equal(installed.length, layout.size);
  for (const row of installed) {
    const entry = layout.get(row.name);
    assert.ok(entry, row.name);
    assert.ok(entry.owners.includes(row.owner), row.name);
    assert.equal(row.columns, entry.columns, row.name);
  }
  console.log("Complete catalog classified");
  await source("DROP TABLE pool_admin_audit");
  await source(grants);
  await assert.rejects(query("managed", "SELECT 1", "pool_restore"));
  await admin(enable);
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
  fencedAtMs = Date.now();
  const end = Math.floor(fencedAtMs / quarter) * quarter;
  const firstBucket = end - quarter;
  const [cursor] = await db.query<{ first: number }>(
    "pool_writer",
    "SELECT first_bucket::float8 AS first FROM gateway_usage_progress"
  );
  assert.ok(cursor);
  const restartFrom = cursor.first;
  assert.ok(restartFrom === end || restartFrom === end + quarter);
  policy(firstBucket, restartFrom);
  run("capture", "managed", "missing_or_live_lease");
  await legacyEnrollment(db, "managed", dir, token);
  assert.equal(
    await db.run("pool_writer", writeSamplingMode(token, "off")),
    true
  );
  assert.equal(await db.run("pool_watch", inactiveSampling(token)), "off");
  await db.run("pool_writer", release(token));
  fencedAtMs = Date.now();
  const markerPassword = randomBytes(32).toString("hex");
  await db.run(
    "proof",
    Effect.gen(function* createObserver() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SET log_statement='none'`;
      yield* sql`SET log_min_error_statement='panic'`;
      yield* sql.unsafe(
        `CREATE ROLE private_marker LOGIN PASSWORD '${markerPassword}'`
      );
      yield* sql`GRANT CONNECT ON DATABASE managed TO private_marker`;
    })
  );
  passwords.set("private_marker", markerPassword);
  const observer = Effect.gen(function* connectedObserver() {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`SELECT 1`;
    run(
      "capture",
      "managed",
      "database_not_isolated\nisolation before sessions=2 pool_owner=0 pool_writer=1 pool_access=0 pool_watch=0 pool_ledger=0 pool_tools=0 pool_sampler=0 other=1 prepared=0"
    );
  });
  await db.run(
    "pool_writer",
    Effect.gen(function* connectedWriter() {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`SELECT 1`;
      yield* Effect.promise(async () => {
        await db.run("private_marker", observer);
      });
    })
  );
  await admin("REVOKE CONNECT ON DATABASE managed FROM private_marker");
  await admin("DROP ROLE private_marker");
  // Release records microseconds. Take the millisecond fence after
  // the last writer connection has actually closed.
  fencedAtMs = Date.now();
  await checkCutoffs(
    source,
    (reason) => {
      run("capture", "managed", reason);
    },
    fencedAtMs
  );
  fencedAtMs = Date.now();
  await source(
    `INSERT INTO ledger_intervals SELECT at_ms,jsonb_build_object('bucket',at_ms),'[]'
      FROM generate_series(${firstBucket}::bigint,${fencedAtMs - quarter},${quarter}) at_ms`
  );
  // One account an administrator disconnected and one still being
  // disconnected: both holds must come back from a restore as they were.
  const held = `to_timestamp(${fencedAtMs - 60_000} / 1000.0)`;
  await source(`INSERT INTO pool_account_audit
    (id,pool,generation,account,operation,phase,outcome,started_at,resolved_at,disconnect_actor)
    VALUES (gen_random_uuid(),'example',1,'disconnected-slot','account.retire',
      'disconnected','applied',${held},${held},'administrator'),
    (gen_random_uuid(),'example',1,'disconnecting-slot','account.retire',
      'disconnecting',NULL,${held},NULL,'administrator')`);
  const holds = async (database: string) =>
    await query(
      database,
      `SELECT account,phase,outcome FROM pool_account_audit
        WHERE operation='account.retire' ORDER BY account`
    );
  const before = await holds("managed");
  assert.equal(before.length, 2);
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
  await target("GRANT CONNECT ON DATABASE restored TO pool_writer, pool_watch");
  const restoredMode = async (owner: typeof token) =>
    await db.run("pool_watch", inactiveSampling(owner), "restored");
  assert.equal(await restoredMode(token), undefined);
  const replacement = await db.run(
    "pool_writer",
    acquire(token.pool, randomUUID(), 60_000),
    "restored"
  );
  assert.equal(await restoredMode(replacement), undefined);
  assert.equal(
    await db.run(
      "pool_writer",
      writeSamplingMode(replacement, "snapshot_only"),
      "restored"
    ),
    true
  );
  assert.equal(await restoredMode(replacement), "snapshot_only");
  await db.run("pool_writer", release(replacement), "restored");
  console.log(
    "Restored off mode ignored until the replacement confirms its own mode"
  );
  await clone();
  // A legacy writer-owned claim has identical contents. Grants must
  // still be checked separately before starting the restored workers.
  await target("ALTER TABLE gateway_usage_writer OWNER TO pool_writer");
  run("check", "restored");
  await target("GRANT CONNECT ON DATABASE restored TO pool_writer");
  await restartRestoredWriter(db);
  // A writer starting on the restored journal keeps both holds: never
  // quarantined, never cleared, so neither account is routed.
  await db.run(
    "pool_writer",
    Effect.gen(function* restartJournal() {
      const owner = yield* acquire("example", randomUUID(), 60_000);
      // A later generation than the seeded rows', so its startup
      // quarantine does run over them.
      assert.ok(owner.generation > 1);
      yield* accountAudit(owner);
      yield* release(owner);
    }),
    "restored"
  );
  assert.deepEqual(await holds("restored"), before);
  console.log("Disconnect holds survive restore and writer restart");
  await clone();
  await target("ALTER TABLE gateway_usage_writer OWNER TO pool_watch");
  run("check", "restored", "unexpected_table_or_permissions");
  await clone();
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
    [
      "ALTER TABLE ledger_attempts ADD COLUMN imported_at bigint",
      "unclassified_schema",
    ],
    [
      "CREATE TABLE unexpected_history(at_ms bigint)",
      "unexpected_table_or_permissions",
    ],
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
    ["UPDATE pool_sampling_mode SET since_ms=9000000000000", "after_cutoff"],
    [
      "UPDATE pool_sampling_mode SET mode='expected'",
      "managed_content_changed",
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
      AND tablename NOT IN ('gateway_outbox','ledger_rates','ledger_intervals','ledger_attempts',
        'gateway_usage_writer','gateway_usage_progress','gateway_usage_ranges',
        'gateway_usage_admissions','ledger_usage_losses')
    LOOP EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE',item.tablename); END LOOP;
    END $$`);
  run("check-telemetry", "restored");
  await target("CREATE TABLE pool_leases(id integer)");
  run("check-telemetry", "restored", "lease_present");
  await clone();
  await target(
    "CREATE TABLE pool_admin_audit(pool text,actor text,action text,account text,outcome text,at timestamptz)"
  );
  await target("ALTER TABLE pool_admin_audit OWNER TO pool_writer");
  await target("GRANT SELECT ON pool_admin_audit TO pool_restore");
  run("check", "restored", "managed_content_changed");
  policy(firstBucket);
  run("capture", "managed", "coverage_policy");
  policy(firstBucket, restartFrom, true);
  await source(`INSERT INTO pool_tool_weeks SELECT pool,(week::date-21)::text,
    jsonb_build_object('version',2,'report',jsonb_build_object('week',(week::date-21)::text))::text
    FROM pool_tool_calendar`);
  rmSync(file("EVIDENCE"));
  run("capture", "managed");
  await clone();
  run("check", "restored");
  await admin("GRANT CONNECT ON DATABASE restored TO pool_access, pool_writer");
  await legacyEnrollment(db, "restored", dir);
  console.log(
    "Legacy enrollment requires an administrator to restart tracking after restore"
  );
  await clone();
  await target("DROP TABLE pool_tool_weeks");
  run("check", "restored", "managed_content_changed");
  await clone();
  await target("DROP TABLE ledger_tool_weeks");
  run("check", "restored", "missing_table");
  // The administrator audit present and holding a disconnect's rows: the
  // caller's uncertain attempt, the journal's ok under who started it and
  // the ok of an administrator who completed it. They restore exactly.
  await source(`CREATE TABLE pool_admin_audit (
    pool text NOT NULL,
    actor text NOT NULL,
    action text NOT NULL CHECK (action IN ('keys.list','keys.revoke',
      'sign-in.start','sign-in.complete','sign-in.status','accounts.disconnect',
      'models.read','models.set-enabled')),
    account text,
    outcome text NOT NULL CHECK (outcome IN ('ok','refused','blocked','uncertain')),
    at timestamptz NOT NULL DEFAULT clock_timestamp()
  )`);
  await source("ALTER TABLE pool_admin_audit OWNER TO pool_writer");
  await source("GRANT SELECT ON pool_admin_audit TO pool_restore");
  await source(`INSERT INTO pool_admin_audit (pool,actor,action,account,outcome,at)
    VALUES ('example','first-admin','accounts.disconnect','disconnected-slot','uncertain',now()-interval '3 seconds'),
    ('example','first-admin','accounts.disconnect','disconnected-slot','ok',now()-interval '2 seconds'),
    ('example','second-admin','accounts.disconnect','disconnected-slot','ok',now()-interval '1 second')`);
  const trail = async (database: string) =>
    await query(
      database,
      "SELECT actor,account,outcome,at FROM pool_admin_audit ORDER BY at"
    );
  const recorded = await trail("managed");
  assert.equal(recorded.length, 3);
  fencedAtMs = Date.now();
  rmSync(file("EVIDENCE"));
  run("capture", "managed");
  await clone();
  run("check", "restored");
  assert.deepEqual(await trail("restored"), recorded);
  console.log("Disconnect audit rows survive capture and restore");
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
