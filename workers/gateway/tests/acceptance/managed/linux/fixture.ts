import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from "node:fs";

import { marker } from "../../privacy.ts";
import { post } from "../access/http.ts";
import { scan } from "../canary.ts";
import { openRun } from "../context.ts";
import type { Run } from "../context.ts";
import { query } from "../pg.ts";
import { POOL, send } from "../pools.ts";
import { stopAll, until } from "../processes.ts";

const poolsUid = 10_002;
const home = "/mnt/fixture";
const runDir = `${home}/run`;
const relay = "/mnt/relay/client.sock";

const prepare = (run: Run) => {
  assert.match(run.cluster.version, /PostgreSQL\) 18\./u);
  // The fixture owns the inputs. Give only Pools access to the files it
  // must read. Never give the Gateway a database URL or account material.
  const launch = `${home}/pools.env`;
  const env = {
    ...run.files.env,
    EVENTS_ADMIN_KEY_FILE: "/mnt/pools/events-admin.key",
    III_URL: run.engine.url,
    ACCESS_PORT: String(run.access.port),
    POOLS_SOCKET: "/mnt/managed/worker.sock",
    POOLS_PEER_UID: "10003",
    POOLS_PEER_GID: "10004",
    POOL_DRAIN_MS: "5000",
    POOL_MAX_AGE_MS: "900000",
    POOL_VAULT_SOCKET: "/mnt/pools/vault.sock",
    POOL_SOCKS_SOCKET: "/mnt/pools/socks.sock",
  };
  writeFileSync(
    launch,
    Object.entries(env)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n"),
    { mode: 0o600 }
  );
  execFileSync("setfacl", [
    "-m",
    `u:${poolsUid}:x`,
    home,
    runDir,
    run.files.dir,
  ]);
  const files = Object.entries(run.files.env)
    .filter(([key]) => key.endsWith("_FILE"))
    .map(([, value]) => value);
  execFileSync("setfacl", ["-m", `u:${poolsUid}:r`, launch, ...files]);
  writeFileSync(`${home}/prepared`, "");
};

export const checkPolicy = async (run: Run, socket: string) => {
  const subject = `member-${marker()}`;
  await run.access.addAdmin(subject, "t-one");
  const device = await run.access.deviceLogin(subject, "t-one");
  const route = "/pool/v1/models/policy";
  const refused = await post(socket, route, {}, device.session);
  assert.equal(refused.status, 403);
  assert.deepEqual(refused.body, { error: "access_denied" });
  const admin = await run.access.adminSignIn(subject, "t-one");
  const allowed = await post(socket, route, {}, admin);
  assert.equal(allowed.status, 200);
  assert.ok(allowed.body);
  const rows = await query<{ outcome: string }>(
    run.db,
    "SELECT outcome FROM pool_admin_audit WHERE pool=$1 AND action='models.read' ORDER BY at",
    [POOL]
  );
  assert.deepEqual(
    rows.map((row) => row.outcome),
    ["refused", "ok"]
  );
  assert.equal(run.transmissions().length, 0);
};

const routes = async (run: Run) => {
  await until("lease", async () => await run.lease(), 60_000);
  await run.access.bind(relay);
  await until(
    "verified connection",
    async () => {
      const answer = await send(relay, {
        method: "GET",
        path: "/readyz",
        timeoutMs: 5000,
      });
      return answer.status === 200 ? true : undefined;
    },
    60_000,
    500
  );
  writeFileSync(`${home}/ready`, "");
  await until(
    "refusals",
    () => (existsSync("/mnt/checked") ? true : undefined),
    90_000
  );

  await checkPolicy(run, relay);
  writeFileSync(`${home}/routed`, "");
  await until(
    "Pools stopped",
    () => (existsSync("/mnt/stopped") ? true : undefined),
    45_000
  );
};

const proof = async () => {
  // The scratch guard reads the full engine config path from procps.
  process.env.COLUMNS = "4096";
  const scope = new AsyncDisposableStack();
  mkdirSync(runDir, { mode: 0o700 });
  const run = await openRun(
    scope,
    "linux",
    runDir,
    "/mnt/proxy",
    "/usr/lib/postgresql/18/bin"
  );
  prepare(run);
  await routes(run);
  const exits = Object.values(await stopAll());
  assert.ok(
    exits.length >= 4 && exits.every((exit) => exit.code === 0 && !exit.forced)
  );
  await run.collect();
  assert.ok(run.assertions.every((item) => item.pass));
  await scope.disposeAsync();

  // Verify the detector on a planted marker before trusting a clean scan.
  const planted = marker();
  const control = `${runDir}/control`;
  writeFileSync(control, planted);
  assert.deepEqual(scan(runDir, { planted }).leaks, ["control: planted"]);
  unlinkSync(control);
  const report = scan(runDir, run.issued);
  assert.ok(Object.keys(run.issued).length > 5 && report.files > 0);
  assert.equal(report.leaks.length, 0);
  assert.equal(scan("/mnt/pools.log", run.issued).leaks.length, 0);
  assert.equal(scan("/mnt/fixture.log", run.issued).leaks.length, 0);
  writeFileSync(`${home}/complete`, "");
};

if (import.meta.main) {
  await proof();
}
