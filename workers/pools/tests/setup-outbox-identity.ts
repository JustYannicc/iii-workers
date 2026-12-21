// Disposable native PostgreSQL only. Exercise the command with actual files,
// separate logins and a second database cloned with identical table OIDs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { startCluster } from "../../gateway/tests/acceptance/managed/pg.ts";
import { passwords, prepare } from "./setup-logins.ts";

const root = mkdtempSync(path.join(tmpdir(), "pool-audit-"));
const config = path.join(root, "access.json");
const alias = path.join(root, "alias");
const file = (role: string) => path.join(root, role);
let pool = "example";
const run = (name: string, ...args: string[]) => {
  const defaultRole = name === "scope.ts" ? "pool_watch" : "pool_owner";
  const result = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "../src/setup", name), ...args],
    {
      env: {
        POOL_DATABASE_URL_FILE: file(
          name === "outbox.ts" ? "pool_writer" : defaultRole
        ),
        ACCESS_CONFIG_FILE: config,
        POOL_NAME: pool,
        POOL_WATCH_ALIAS_FILE: alias,
      },
      encoding: "utf-8",
      timeout: 25_000,
    }
  );
  for (const secret of passwords.values()) {
    assert.equal((result.stdout + result.stderr).includes(secret), false);
  }
  return result;
};
const check = (reason?: string) => {
  const result = run("outbox.ts");
  if (reason === undefined) {
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.stdout,
      "Both logins reach public.events_admin_outbox.\n"
    );
  } else {
    assert.equal(result.status, 1, reason);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /pool_writer resolved .*pool_access resolved .*Keep workers stopped\./su
    );
    assert.equal(result.stderr.includes("sensitive"), false);
    console.log("Refused", reason);
  }
};

const proof = async (pgBin: string) => {
  await using cleanup = new AsyncDisposableStack();
  const cluster = await startCluster({
    pgBin,
    dataDir: file("pg"),
    logFile: file("pg.log"),
  });
  cleanup.defer(cluster.stop);
  const { query } = await prepare(
    cluster.port,
    "proof",
    cluster.password,
    root,
    cleanup
  );
  writeFileSync(alias, randomBytes(32), { mode: 0o600 });
  const configure = (database: string) => {
    const url = new URL(readFileSync(file("pool_access"), "utf-8"));
    url.pathname = `/${database}`;
    writeFileSync(
      config,
      JSON.stringify({ databaseUrl: url.href, policy: {} }),
      { mode: 0o600 }
    );
  };
  configure("managed");
  const setup = run("database.ts", "init");
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(run("scope.ts").status, 0);
  pool = "example-typo";
  assert.equal(run("scope.ts").status, 1);
  pool = "example";
  console.log("Watch confirmed the installed pool and refused another name.");
  check();
  await query(
    "proof",
    "CREATE DATABASE twin TEMPLATE managed OWNER pool_owner"
  );
  try {
    configure("twin");
    check("same table OIDs in a second database");
  } finally {
    await query("proof", "DROP DATABASE twin WITH (FORCE)");
    configure("managed");
  }
  await query("proof", "ALTER ROLE pool_access SET search_path=pool_access");
  check("changed path to same view");
  await query("proof", "ALTER ROLE pool_access RESET search_path");
  await query("proof", "ALTER DATABASE managed OWNER TO proof");
  check("base table and view not owned by the database owner");
  await query("proof", "ALTER DATABASE managed OWNER TO pool_owner");
  const owner = async (sql: string) => await query("pool_owner", sql);
  await owner(
    "CREATE RULE extra AS ON INSERT TO events_admin_outbox DO ALSO NOTHING"
  );
  check("extra table rule");
  await owner("DROP RULE extra ON events_admin_outbox");
  await owner(
    "CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RETURN NULL; END'"
  );
  await owner(
    "CREATE TRIGGER extra BEFORE INSERT ON events_admin_outbox FOR EACH ROW EXECUTE FUNCTION refuse()"
  );
  check("extra trigger");
  await owner("DROP TRIGGER extra ON events_admin_outbox");
  await owner(
    "CREATE RULE extra AS ON INSERT TO pool_access.events_admin_outbox DO ALSO NOTHING"
  );
  check("extra view rule");
  await owner("DROP RULE extra ON pool_access.events_admin_outbox");
  await owner(
    "CREATE OR REPLACE VIEW pool_access.events_admin_outbox AS SELECT operation,outcome FROM public.events_admin_outbox WHERE false"
  );
  check("changed view");
  await owner("CREATE TABLE sensitive (operation text,outcome text)");
  await owner(
    "CREATE OR REPLACE VIEW pool_access.events_admin_outbox AS SELECT operation,outcome FROM public.sensitive"
  );
  check("second base table");
  await owner("DROP VIEW pool_access.events_admin_outbox");
  await query(
    "pool_access",
    "CREATE TABLE events_admin_outbox (operation text,outcome text)"
  );
  check("shadow table");
  await query("pool_access", "DROP TABLE events_admin_outbox");
  check("missing view");
  assert.equal(run("database.ts", "init").status, 0);
  check();
  await owner(
    "REVOKE INSERT(operation,outcome) ON pool_access.events_admin_outbox FROM pool_access"
  );
  check("missing producer grant");
};

try {
  const pgBin = process.env.MANAGED_PG_BIN;
  assert.ok(pgBin !== undefined);
  await proof(pgBin);
} finally {
  rmSync(root, { recursive: true, force: true });
}
