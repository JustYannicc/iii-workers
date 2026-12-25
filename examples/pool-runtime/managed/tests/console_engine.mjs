// Proves the console port on the pinned iii engine, on fresh loopback ports and in a temporary
// home: node examples/pool-runtime/managed/tests/console_engine.mjs
// The supervisor needs Python 3.10. Name one in PYTHON if python3 is older.
// The engine entry is the one a release freezes and all three checks are Gateway's own. The pool's
// other workers are stand-ins, so this says nothing about Docker or the other panels.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, connect } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

import { iiiBin, prepareIii } from "../../../../scripts/engine-iii.ts";

const here = import.meta.dirname;
const runtime = path.resolve(here, "../..");
const VAULT = "keeper";
const python = process.env.PYTHON ?? "python3";

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
};
const reachable = async (host, port) => {
  const socket = connect({ host, port, timeout: 1000 });
  const answer = await Promise.race([
    once(socket, "connect").then(
      () => true,
      () => false
    ),
    once(socket, "timeout").then(() => false),
  ]);
  socket.destroy();
  return answer;
};

await prepareIii();
const home = mkdtempSync(path.join(tmpdir(), "console-engine-"));
const [main, writer, port] = [
  await freePort(),
  await freePort(),
  await freePort(),
];
const frozen = execFileSync(
  python,
  [
    "-IBSc",
    "import sys; sys.path.insert(0, sys.argv[1]); from managed import engine_release; print(engine_release._compose(sys.argv[2], None))",
    runtime,
    VAULT,
  ],
  { encoding: "utf-8" }
);
const compose = `${frozen.split("\ncontainers:\n")[0]}\ncontainers: {}\n`
  .replaceAll("39869", String(main))
  .replaceAll("39874", String(writer))
  .replaceAll("39875", String(port))
  .replace("/opt/pool/project/config", path.join(home, "config"));
writeFileSync(path.join(home, "worker-compose.yaml"), compose);

const env = {
  HOME: home,
  III_TELEMETRY_ENABLED: "false",
  PATH: process.env.PATH,
};
const children = [];
const start = (command, args, options = {}) => {
  const child = spawn(command, args, {
    cwd: home,
    env,
    stdio: ["pipe", "ignore", "ignore"],
    ...options,
  });
  children.push(child);
  return child;
};
const stop = async (child) => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([once(child, "exit"), delay(15_000)]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
};
const until = async (what, test) => {
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    const value = await test().catch(() => false);
    if (value) return value;
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${what}`);
};

const trusted = `ws://127.0.0.1:${main}`;
const quiet = { enableMetricsReporting: false, otel: { enabled: false } };
const workers = [];
const stand = (name, ids) => {
  const worker = registerWorker(trusted, { ...quiet, workerName: name });
  workers.push(worker);
  for (const id of ids) {
    worker.registerFunction(id, async () =>
      id === "pools::status"
        ? { protocol: 1, ready: true }
        : { from: "the pool" }
    );
  }
  return worker;
};
const client = (mode) => {
  const child = spawn(
    process.execPath,
    [
      path.join(here, "release_linux/inside_console.mjs"),
      `ws://127.0.0.1:${port}`,
      mode,
    ],
    { env: { ...process.env }, stdio: ["pipe", "pipe", "inherit"] }
  );
  children.push(child);
  const seen = [];
  createInterface({ input: child.stdout }).on("line", (text) => {
    if (/^CONSOLE [a-z-]+ (?:ok|failed)$/u.test(text)) {
      seen.push(text);
      console.log(text);
    }
  });
  return { child, seen };
};
const finished = async ({ child, seen }) => {
  if (child.exitCode === null) await once(child, "exit");
  assert.equal(child.exitCode, 0);
  assert.ok(seen.length > 0 && seen.every((text) => text.endsWith(" ok")));
};
const absent = async () => await finished(client("absent"));

try {
  const boot = async () => {
    const engine = start(iiiBin(), [
      "--no-update-check",
      "compose",
      "--up",
      "--file",
      path.join(home, "worker-compose.yaml"),
    ]);
    await until("the engine", () => reachable("127.0.0.1", port));
    return engine;
  };
  const engine = await boot();
  for (const { address, family, internal } of Object.values(
    networkInterfaces()
  ).flat()) {
    if (family === "IPv4" && !internal)
      assert.equal(await reachable(address, port), false);
  }
  console.log("CONSOLE loopback-by-default ok");

  const admin = stand("proof-admin", []);
  const ask = (function_id, payload = {}) =>
    admin.call({
      function_id,
      namespace: "default",
      payload,
      timeoutMs: 10_000,
    });
  let pools = stand("pools", ["pools::status"]);
  for (const [name, ...ids] of [
    ["secrets", "secrets::get"],
    ["state", "state::get"],
    ["cron", "cron::on-tick"],
    ["tailscale", "tailscale::egress::status"],
    ["events", "events::status"],
    ["watch", "watch::status", "watch::failure-detail"],
    ["ledger", "ledger::status"],
    ["access", "access::status"],
    [VAULT, `${VAULT}::secrets::get`],
  ])
    stand(name, [`${name}::resolve`, ...ids]);
  // Events observes under its own name, as in a pool.
  stand("events-recorder", []).observe(
    { function_id: "engine::on-workers-changed", namespace: "default" },
    "events::status",
    { id: "events" }
  );
  // Only a personal Gateway serves these. Here they exist, so their refusal is the port's doing.
  stand("resets", ["gateway::resets::list", "gateway::resets::use"]);
  await absent();

  const gateway = () =>
    start(process.execPath, [path.join(here, "console_stub.ts")], {
      env: {
        ...env,
        III_DISABLE_TRACE_PAYLOADS: "1",
        III_EFFECT_FAILURE_WIRE_MODE: "redacted",
        III_URL: trusted,
      },
    });
  let front = gateway();
  const functions = async () =>
    (await ask("engine::functions::list", { include_internal: true }))
      .functions;
  const has = async (id) =>
    (await functions()).some(
      (row) => row.function_id === id && row.namespace === "default"
    );
  await until("Gateway", () => has("gateway::console::admit"));

  assert.deepEqual(
    JSON.parse(
      execFileSync(
        python,
        [
          "-IBS",
          path.join(here, "console_supervisor.py"),
          iiiBin(),
          trusted,
          VAULT,
        ],
        { encoding: "utf-8", env, timeout: 60_000 }
      )
    ),
    { gateway: true, serving: true }
  );
  console.log("CONSOLE supervisor-reads-the-pool ok");

  const follower = client("follow");
  follower.child.stdin.write("\n");
  await until("a followed session", async () => follower.seen.length === 1);

  const before = await functions();
  const session = client("session");
  session.child.stdin.write(
    `${JSON.stringify({ backend: VAULT, functions: before })}\n`
  );
  await until("the session's impostors", async () =>
    session.seen.includes("CONSOLE holding ok")
  );
  // A pool worker restarts while impostors hold its name and ids in the console's namespace.
  await pools.shutdown();
  await delay(6000);
  assert.equal(await has("pools::status"), false);
  pools = stand("pools", ["pools::status"]);
  await until("the returned worker", () => has("pools::status"));
  assert.deepEqual(await ask("pools::status"), { protocol: 1, ready: true });
  const after = await functions();
  const owned = (rows) =>
    rows
      .filter((row) => row.namespace === "default")
      .map((row) => `${row.function_id} ${row.worker_name}`)
      .toSorted();
  assert.deepEqual(owned(after), owned(before));
  const taken = after
    .filter((row) => row.namespace === "console")
    .map((row) => row.function_id);
  assert.ok(
    taken.length > 0 &&
      taken.every((id) => /::console-[0-9a-f-]{36}$/u.test(id))
  );
  const connected = (await ask("engine::workers::list")).workers
    .filter((row) => row.status === "connected" && row.name === "pools")
    .map((row) => row.namespace);
  assert.deepEqual(connected.toSorted(), ["console", "default"]);
  console.log("CONSOLE pool-worker-returns-to-its-name ok");
  session.child.stdin.write("\n");
  await finished(session);
  // The hosted rehearsal expects exactly these records, in this order.
  const expected = JSON.parse(
    execFileSync(
      python,
      [
        "-IBSc",
        "import json, sys; sys.path[:0] = sys.argv[1:]; import inside_console; print(json.dumps(inside_console.SESSION))",
        path.join(here, "release_linux"),
        runtime,
      ],
      { encoding: "utf-8" }
    )
  );
  assert.deepEqual(
    session.seen,
    expected.map((name) => `CONSOLE ${name} ok`)
  );

  await stop(front);
  await until(
    "Gateway to leave",
    async () => !(await has("gateway::console::admit"))
  );
  await absent();
  front = gateway();
  await until("Gateway again", () => has("gateway::console::admit"));
  follower.child.stdin.write("\n");
  await until("the followed session", async () => follower.seen.length === 2);

  // A replaced engine listens before its Gateway serves. An open tab is refused meanwhile, retries
  // and gets in without anyone touching it.
  await stop(front);
  await stop(engine);
  assert.equal(await reachable("127.0.0.1", port), false);
  await boot();
  await absent();
  front = gateway();
  await until("Gateway on the new engine", () =>
    has("gateway::console::admit")
  );
  follower.child.stdin.write("\n");
  await until(
    "the followed session on the new engine",
    async () => follower.seen.length === 3
  );
  follower.child.stdin.end();
  await finished(follower);
  console.log("Console port verified on the pinned engine");
} finally {
  await Promise.all(workers.map((worker) => worker.shutdown()));
  for (const child of children.toReversed()) await stop(child);
  rmSync(home, { force: true, recursive: true });
}
process.exit();
