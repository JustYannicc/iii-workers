// Only against a disposable PostgreSQL 18 cluster. Each worker logs in as
// itself, including the login the command must turn away on a second run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import {
  acquire,
  check,
  createLeaseTable,
  lookup,
  release,
} from "iii-effect-adapters/generation";

import { store } from "../../access/src/store.ts";
import { accountAudit } from "../../gateway/src/proxy/account-audit.ts";
import { makeRouter } from "../../gateway/src/routing/router.ts";
import { wireGrants } from "../../gateway/src/team/grant-wiring.ts";
import { adminJournal } from "../../gateway/src/team/managed-admin-audit.ts";
import { managedExclusions } from "../../gateway/src/team/managed-recovery.ts";
import { openOutbox } from "../../gateway/src/team/outbox.ts";
import { startCluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import { sweep } from "../../ledger/src/maintenance.ts";
import { setup } from "../../watch/src/monitor.ts";
import { checkAdministrator } from "./setup-administrator.ts";
import { checkAuditGrants } from "./setup-audit.ts";
import { checkUsageRetention, passwords, prepare } from "./setup-logins.ts";
import { race } from "./setup-race.ts";
import { checkRestartReader } from "./setup-reader.ts";
import {
  checkLegacyRestartClaim,
  checkRestartGrants,
  checkWriterClaimWithoutCreate,
} from "./setup-restart.ts";
import { firstSamplingMode, nextSamplingMode } from "./setup-sampling-mode.ts";
import { checkSampling } from "./setup-sampling.ts";

const dir = mkdtempSync(path.join(tmpdir(), "pool-db-"));
const pool = "example";
const owner = randomUUID();
const alias = path.join(dir, "alias");
const key = Redacted.make(randomBytes(32).toString("hex"));

const command = (
  role: string,
  action: string,
  success = true,
  prefix = "",
  expectedOutput?: string
) => {
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup/database.ts"), action],
    {
      env: {
        POOL_NAME: pool,
        POOL_DATABASE_URL_FILE: path.join(dir, role),
        POOL_WATCH_ALIAS_FILE: alias,
      },
      encoding: "utf-8",
      timeout: 30_000,
    }
  );
  assert.equal(
    result.status,
    success ? 0 : 1,
    `${role} ${action} unexpected exit`
  );
  assert.equal(
    result.stdout,
    success
      ? (expectedOutput ??
          (action === "grant-restart-coverage"
            ? "Restart coverage is already available.\n"
            : `${action} complete\n`))
      : ""
  );
  assert.equal(
    result.stderr,
    success
      ? ""
      : `${prefix}${action} failed. Check the private files, database role and prerequisites.\n`
  );
};

const writer = Effect.gen(function* startWriter() {
  yield* createLeaseTable;
  const token = yield* acquire(pool, owner, 60_000);
  const grants = yield* wireGrants(token, { accounts: [], drainMs: 5000 });
  yield* accountAudit(token);
  const routing = makeRouter({
    pool,
    generation: token.generation,
    grantExclusions: yield* managedExclusions(token, token, grants.feed),
    check: check(token),
    key,
    inventory: Effect.succeed([]),
    maxQueue: 1,
    maxWaitMs: 5000,
    pinMs: 5000,
    maxAgeMs: 5000,
  });
  yield* routing.initialize;
  yield* grants.recover;
  yield* routing.recover;
  const { tools } = yield* openOutbox(token, true);
  assert.ok(tools);
  const hold = yield* tools.prepare();
  hold().invalidate();
  yield* tools.flush();
  assert.equal((yield* tools.report()).weeks.length, 4);
  yield* adminJournal(token)({
    actor: "test",
    action: "models.read",
    account: null,
    outcome: "ok",
  });
  return token;
});

const proof = async (port: number, username: string, password: string) => {
  await using cleanup = new AsyncDisposableStack();
  const db = await prepare(port, username, password, dir, cleanup);
  const { run, query } = db;
  writeFileSync(alias, randomBytes(1), { mode: 0o600 });
  command("pool_owner", "init", false);
  const before = await query(
    "pool_owner",
    "SELECT to_regclass('pool_leases') IS NULL AS empty"
  );
  assert.deepEqual(before, [{ empty: true }]);
  const aliasKey = randomBytes(32);
  writeFileSync(alias, aliasKey, { mode: 0o600 });
  process.env.POOL_WATCH_ALIAS_FILE = alias;
  process.env.POOL_NAME = pool;
  await race(db, username);
  command("pool_owner", "init");
  command("pool_owner", "init");
  await query(
    "pool_owner",
    "REVOKE SELECT(generation) ON gateway_usage_writer FROM pool_ledger"
  );
  command("pool_owner", "init");
  command("pool_writer", "grant-restart-coverage");
  await checkRestartGrants(db);
  await query("pool_owner", "DROP TABLE watch_grant_feed");
  command("pool_owner", "migrate-grants", false);
  await query(
    "pool_owner",
    "ALTER TABLE watch_grant_attempts DROP COLUMN pool, DROP COLUMN generation, DROP COLUMN drain_deadline"
  );
  await query(
    "pool_owner",
    `INSERT INTO watch_grant_attempts
    (attempt_id,account_id,grant_id,provider,state,created_at,updated_at,before_state,expected_state)
    VALUES ('kept','test','test','test','prepared',0,0,'{}','{}')`
  );
  command("pool_owner", "migrate-grants");
  command("pool_owner", "migrate-grants");
  const kept = await query(
    "pool_owner",
    "SELECT attempt_id FROM watch_grant_attempts"
  );
  assert.deepEqual(kept, [{ attempt_id: "kept" }]);
  command(
    "pool_owner",
    "init",
    false,
    "Reconcile held grants without a pool before starting any writer.\n"
  );
  assert.deepEqual(
    await query("pool_owner", "SELECT generation FROM pool_leases"),
    []
  );
  await query(
    "pool_owner",
    "UPDATE watch_grant_attempts SET state='abandoned' WHERE attempt_id='kept' AND pool IS NULL AND state='prepared'"
  );
  command("pool_owner", "init");
  writeFileSync(alias, randomBytes(32));
  command("pool_owner", "init", false);
  writeFileSync(alias, aliasKey);
  command("pool_writer", "init", false);
  command("pool_access", "grant-enrollment", false);
  command("pool_watch", "link-enrollment", false);
  command("pool_writer", "grant-sampling", false);
  console.log("Owner setup repeated. Premature commands refused.");
  let token = await run("pool_writer", writer);
  await checkRestartReader(db);
  const claimOwner = await query(
    "pool_owner",
    `SELECT tableowner FROM pg_tables WHERE schemaname='public'
      AND tablename='gateway_usage_writer'`
  );
  assert.deepEqual(claimOwner, [{ tableowner: "pool_owner" }]);
  await checkWriterClaimWithoutCreate(db, token);
  const firstGeneration = token.generation;
  const initial = token;
  await firstSamplingMode(db, initial, dir);
  await run("pool_writer", release(token));
  command("pool_owner", "init");
  token = await run("pool_writer", writer);
  assert.equal(token.generation, firstGeneration + 1);
  await nextSamplingMode(db, initial, token);
  command("pool_owner", "init", false);
  command("pool_owner", "migrate-grants", false);
  await run(
    "pool_access",
    store(
      {
        issuer: "https://example.com",
        clientId: "example",
        deviceEndpoint: "device",
        tokenEndpoint: "token",
        jwksUri: "keys",
        verificationOrigin: "https://example.com",
        acr: "test",
        teams: [],
        admins: [],
        toolsOnly: [],
        entitlements: [],
        maxConcurrent: 1,
        staticPerMinute: 1,
      },
      check(token)
    ).initialize
  );
  const link = async (round: number) => {
    command("pool_access", "grant-enrollment");
    command("pool_watch", "link-enrollment");
    command("pool_writer", "grant-sampling");
    await run(
      "pool_watch",
      setup({
        token,
        delivery: null,
        healthFile: path.join(dir, "health"),
        policy: {
          zone: "UTC",
          prices: [],
          weekStartsOn: 1,
          annualLimit: null,
          otherMonthlyUsd: null,
        },
      })
    );
    await run("pool_ledger", sweep(181));
    console.log(`Restricted worker setup ${round} complete`);
  };
  await link(1);
  await link(2);
  await checkUsageRetention(db);
  await Promise.all(
    ["pool_access", "pool_watch", "pool_ledger", "pool_sampler"].map(
      async (role) => {
        assert.deepEqual(await run(role, lookup(pool, owner)), token);
        await assert.rejects(
          query(role, "UPDATE pool_leases SET generation=generation+1")
        );
        await assert.rejects(query(role, "DELETE FROM pool_leases"));
      }
    )
  );
  await checkSampling(db, username, token, dir, key);
  await checkAuditGrants(db, token, dir);
  await query(
    "pool_watch",
    "SELECT * FROM access_enrollment, ledger_intervals"
  );
  await Promise.all(
    ["access_directory", "access_audit", "access_enrollment"].map(
      async (table) => {
        await assert.rejects(
          query("pool_watch", `SELECT * FROM pool_access.${table}`)
        );
      }
    )
  );
  assert.deepEqual(
    await query(
      "pool_watch",
      `SELECT column_name FROM information_schema.columns
    WHERE table_schema='pool_access' AND table_name='verified_enrollment' ORDER BY ordinal_position`
    ),
    ["team", "at_ms", "enrolled"].map((column_name) => ({ column_name }))
  );
  assert.deepEqual(
    await query("pool_watch", "SELECT * FROM pool_access.enrollment_status"),
    [{ verified: true, cutoff: null }]
  );
  await query("pool_tools", "SELECT * FROM ledger_tool_weeks");
  const toolTables = await query(
    "pool_writer",
    `SELECT tablename, tableowner FROM pg_tables WHERE schemaname='public'
      AND tablename IN ('pool_tool_calendar', 'pool_tool_weeks') ORDER BY tablename`
  );
  assert.deepEqual(toolTables, [
    { tablename: "pool_tool_calendar", tableowner: "pool_writer" },
    { tablename: "pool_tool_weeks", tableowner: "pool_writer" },
  ]);
  await assert.rejects(query("pool_tools", "SELECT * FROM pool_tool_calendar"));
  await assert.rejects(query("pool_tools", "SELECT * FROM pool_tool_weeks"));
  await assert.rejects(query("pool_tools", "SELECT * FROM ledger_attempts"));
  await run(
    "pool_sampler",
    SqlClient.SqlClient.use((sql) =>
      sql.withTransaction(sql`LOCK TABLE gateway_policy_audit IN SHARE MODE`)
    )
  );
  await query(
    "pool_sampler",
    "SELECT * FROM gateway_route_state, watch_alias_scope"
  );
  await query(
    "pool_sampler",
    "INSERT INTO watch_readings VALUES (1,'sample','test')"
  );
  await query("pool_watch", "DELETE FROM watch_readings WHERE at_ms=1");
  await run("pool_writer", release(token));
  await checkLegacyRestartClaim(
    db,
    command,
    async () => {
      await checkRestartReader(db);
    },
    username
  );
  const legacy = await run("pool_writer", writer);
  assert.equal(legacy.generation, token.generation + 1);
  await run("pool_writer", release(legacy));
  await query("pool_owner", "DROP TABLE watch_grant_attempts");
  command("pool_owner", "init", false);
  console.log(
    "Lease locks, protected reads and writes, replacement and missing history checked."
  );
};

const native = async (pgBin: string) => {
  const cluster = await startCluster({
    pgBin,
    dataDir: path.join(dir, "pg"),
    logFile: path.join(dir, "pg.log"),
  });
  try {
    await proof(cluster.port, "proof", cluster.password);
    for (const secret of passwords.values()) {
      assert.equal(cluster.log().includes(secret), false);
    }
  } finally {
    cluster.stop();
  }
  await checkAdministrator(pgBin, dir);
};

try {
  const pgBin = process.env.MANAGED_PG_BIN;
  if (pgBin === undefined) {
    const port = Number(process.env.OUTBOX_TEST_PORT);
    const password = process.env.OUTBOX_TEST_PASSWORD;
    assert.ok(
      Number.isInteger(port) &&
        port > 1024 &&
        port !== 5432 &&
        port <= 65_535 &&
        password !== undefined &&
        password.length >= 16,
      "Set MANAGED_PG_BIN or supply a disposable loopback PostgreSQL instance"
    );
    await proof(port, "postgres", password);
  } else {
    await native(pgBin);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
