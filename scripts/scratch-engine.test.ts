import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { parse } from "yaml";

import { composeFile, nextEnv, settingsFile } from "./engine-files.ts";
import {
  composeState,
  listenersOffLoopback,
  projectProcesses,
} from "./engine-process.ts";
import {
  envFileAllows,
  isEngineCommand,
  markerPath,
  refusal,
  systemProbes,
} from "./scratch-engine.ts";
import type { Marker, Probes } from "./scratch-engine.ts";
import { isRecord } from "./worker-shape.ts";

const roots: string[] = [];
after(() => {
  for (const root of roots) {
    rmSync(root, { force: true, recursive: true });
  }
});

/** A worktree root; with `marker`, one whose scratch engine runs on port 50123 as pid 4242. */
const worktree = (marker?: Partial<Marker>) => {
  const root = mkdtempSync(path.join(tmpdir(), "scratch-engine-"));
  roots.push(root);
  if (marker !== undefined) {
    mkdirSync(path.dirname(markerPath(root)), { recursive: true });
    writeFileSync(
      markerPath(root),
      JSON.stringify({
        composePid: 4241,
        httpPort: 50_124,
        iii: "0.27.1",
        pid: 4242,
        port: 50_123,
        startedAt: "2026-12-12T00:00:00.000Z",
        url: "ws://127.0.0.1:50123",
        ...marker,
      })
    );
  }
  return root;
};

/** The engine pid 4242 alive, this worktree's engine, listening on 50123, unless a case says otherwise. */
const probes = (overrides: Partial<Probes> = {}): Probes => ({
  alive: (pid) => pid === 4242,
  engineOf: (pid) => pid === 4242,
  listening: (pid, port) => pid === 4242 && port === 50_123,
  ...overrides,
});

const SCRATCH = "ws://127.0.0.1:50123";

await test("this worktree's live scratch engine is accepted", () => {
  assert.equal(refusal(SCRATCH, worktree({}), {}, probes()), undefined);
});

await test("localhost or [::1] on the right port: refused, since only 127.0.0.1 is the engine's", () => {
  for (const url of ["ws://localhost:50123", "ws://[::1]:50123"]) {
    assert.match(
      refusal(url, worktree({}), {}, probes()) ?? "",
      /host is not 127\.0\.0\.1/u
    );
  }
});

await test("no marker: refused", () => {
  assert.match(
    refusal(SCRATCH, worktree(), {}, probes()) ?? "",
    /has no scratch engine/u
  );
});

await test("a marker that is not one pnpm engine wrote counts as none", () => {
  const root = worktree({});
  writeFileSync(
    markerPath(root),
    JSON.stringify({ pid: "4242", port: 50_123, url: SCRATCH })
  );
  assert.match(
    refusal(SCRATCH, root, {}, probes()) ?? "",
    /has no scratch engine/u
  );
});

await test("a dead pid: refused", () => {
  assert.match(
    refusal(SCRATCH, worktree({}), {}, probes({ alive: () => false })) ?? "",
    /pid 4242\) is not running/u
  );
});

await test("a port that is not the marker's: refused", () => {
  assert.match(
    refusal("ws://127.0.0.1:50999", worktree({}), {}, probes()) ?? "",
    /port 50999, and this worktree's scratch engine is on port 50123/u
  );
});

await test("the reserved port: refused, even with a marker that names it", () => {
  const root = worktree({ port: 49_134, url: "ws://127.0.0.1:49134" });
  const everything = probes({
    alive: () => true,
    engineOf: () => true,
    listening: () => true,
  });
  assert.match(
    refusal("ws://127.0.0.1:49134", root, {}, everything) ?? "",
    /49134, which is reserved/u
  );
  assert.match(
    refusal("ws://localhost:49134", root, {}, everything) ?? "",
    /reserved/u
  );
});

await test("a live pid that is not this worktree's iii engine: refused, though it listens", () => {
  // Such as a tunnel's process, named in a marker written by hand.
  assert.match(
    refusal(SCRATCH, worktree({}), {}, probes({ engineOf: () => false })) ?? "",
    /not the iii engine of this worktree/u
  );
});

await test("a live pid that is not listening on the port: refused", () => {
  assert.match(
    refusal(SCRATCH, worktree({}), {}, probes({ listening: () => false })) ??
      "",
    /not listening on 127.0.0.1:50123/u
  );
});

await test("an address off this machine: refused before the marker is read", () => {
  assert.match(
    refusal("ws://example.org:50123", worktree({}), {}, probes()) ?? "",
    /host is not 127\.0\.0\.1/u
  );
});

await test("III_URL unset or not an address: refused", () => {
  assert.match(
    refusal(undefined, worktree({}), {}, probes()) ?? "",
    /not set/u
  );
  assert.match(refusal("", worktree({}), {}, probes()) ?? "", /not set/u);
  assert.match(
    refusal("not a url", worktree({}), {}, probes()) ?? "",
    /not a ws:\/\/ address/u
  );
});

await test("III_ALLOW_SHARED_ENGINE=1 lets every case through, and only 1 does", () => {
  const allow = { III_ALLOW_SHARED_ENGINE: "1" };
  const dead = probes({
    alive: () => false,
    engineOf: () => false,
    listening: () => false,
  });
  for (const url of [
    "ws://127.0.0.1:49134",
    "ws://127.0.0.1:50999",
    "ws://example.org:49134",
  ]) {
    assert.equal(refusal(url, worktree(), allow, dead), undefined);
  }
  assert.notEqual(
    refusal(
      "ws://127.0.0.1:50999",
      worktree(),
      { III_ALLOW_SHARED_ENGINE: "true" },
      dead
    ),
    undefined
  );
});

await test("the refusal never repeats a host name", () => {
  const reason = refusal("ws://example.org:50123", worktree(), {}, probes());
  assert.doesNotMatch(reason ?? "", /example\.org/u);
});

await test(".env: III_URL replaced where it stood, other lines kept and named", () => {
  const { carried, dropped, text } = nextEnv(
    "# note\nIII_URL=ws://127.0.0.1:49999\nexport TOKEN=abc\nIII_URL=dup\nOTHER=1\nIII_ALLOW_SHARED_ENGINE=1",
    SCRATCH
  );
  assert.equal(text, `# note\nIII_URL=${SCRATCH}\nexport TOKEN=abc\nOTHER=1\n`);
  assert.deepEqual(carried, ["TOKEN", "OTHER"]);
  assert.deepEqual(dropped, ["III_ALLOW_SHARED_ENGINE"]);
});

await test(".env: written fresh, or III_URL added at the end", () => {
  assert.deepEqual(nextEnv("", SCRATCH), {
    carried: [],
    dropped: [],
    text: `III_URL=${SCRATCH}\n`,
  });
  assert.equal(nextEnv("A=1\n", SCRATCH).text, `A=1\nIII_URL=${SCRATCH}\n`);
});

await test("the compose file owns an engine on loopback, and binds every listener there", () => {
  const file: unknown = parse(composeFile(50_123, 50_124));
  assert.ok(
    isRecord(file) && isRecord(file.engine) && isRecord(file.containers)
  );
  assert.equal(file.engine.url, SCRATCH);
  assert.ok(
    isRecord(file.engine.workers) && "configuration" in file.engine.workers
  );
  assert.deepEqual(Object.keys(file.containers).toSorted(), [
    "http",
    "secrets",
    "state",
    "storage",
  ]);
  const { http, storage } = file.containers;
  assert.ok(isRecord(http));
  assert.deepEqual(http.config_override, { host: "127.0.0.1", port: 50_124 });
  assert.match(JSON.stringify(storage), /"bind_address":"127\.0\.0\.1:0"/u);
  assert.match(JSON.stringify(storage), /"provider":"local"/u);
});

const hasLsof = (() => {
  try {
    execFileSync("lsof", ["-v"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

await test(
  "on this machine: lsof sees a listener on the marker's port, and not once it closes",
  { skip: hasLsof ? false : "no lsof here" },
  async () => {
    const server = createServer();
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(isRecord(address));
    const port = Number(address.port);
    const url = `ws://127.0.0.1:${port}`;
    const root = worktree({ pid: process.pid, port, url });
    // This test process is no iii engine; only the engine probe is stood in for.
    const real = { ...systemProbes, engineOf: () => true };
    try {
      assert.equal(refusal(url, root, {}, real), undefined);
      assert.match(
        refusal(url, root, {}) ?? "",
        /not the iii engine of this worktree/u
      );
    } finally {
      server.close();
      await once(server, "close");
    }
    assert.match(refusal(url, root, {}, real) ?? "", /is not listening/u);
    assert.equal(systemProbes.alive(process.pid), true);
  }
);

await test("the override in .env is noticed, so it can be refused there", () => {
  const root = worktree();
  writeFileSync(path.join(root, ".env"), `III_URL=${SCRATCH}\n`);
  assert.equal(envFileAllows(root), false);
  writeFileSync(
    path.join(root, ".env"),
    `III_URL=${SCRATCH}\nexport III_ALLOW_SHARED_ENGINE=1\n`
  );
  assert.equal(envFileAllows(root), true);
});

await test("iii ps: only the processes of this compose file are this engine's", () => {
  const ps = JSON.stringify([
    {
      compose_file: "/w/a/.iii/engine/worker-compose.yaml",
      kind: "engine",
      pid: 11,
    },
    {
      compose_file: "/w/a/.iii/engine/worker-compose.yaml",
      kind: "worker",
      name: "state",
      pid: 12,
    },
    {
      compose_file: "/w/b/.iii/engine/worker-compose.yaml",
      kind: "engine",
      pid: 21,
    },
    { kind: "engine", pid: 31 },
  ]);
  assert.deepEqual(
    projectProcesses(ps, "/w/a/.iii/engine/worker-compose.yaml").map(
      (each) => each.pid
    ),
    [11, 12]
  );
  assert.deepEqual(projectProcesses("not json", "/w/a"), []);
  const withOdd = JSON.stringify([
    { kind: "worker", pid: null },
    {
      compose_file: "/w/a/.iii/engine/worker-compose.yaml",
      kind: "engine",
      pid: 11,
    },
  ]);
  assert.deepEqual(
    projectProcesses(withOdd, "/w/a/.iii/engine/worker-compose.yaml").map(
      (each) => each.pid
    ),
    [11]
  );
});

const status = (...states: string[]) =>
  JSON.stringify({ containers: states.map((state) => ({ state })) });

await test("compose::status: ready when every container is, failed as soon as one is", () => {
  assert.equal(composeState(status("ready", "ready")), "ready");
  assert.equal(composeState(status("ready", "starting")), "waiting");
  assert.equal(composeState(status("starting", "failed")), "failed");
  assert.equal(composeState(status()), "waiting");
  assert.equal(composeState("{}"), "waiting");
});

await test("a stored entry gets the loopback values and keeps the rest", () => {
  const stored = [
    "id: default-storage",
    "name: Storage",
    "description: Object storage.",
    "value:",
    "  buckets: {}",
    "  providers:",
    "    local: null",
    "  extra: kept",
    "",
  ].join("\n");
  const file: unknown = parse(
    settingsFile(stored, {
      buckets: { scratch: { provider: "local" } },
      providers: { local: { http: { bind_address: "127.0.0.1:0" } } },
    })
  );
  assert.deepEqual(file, {
    description: "Object storage.",
    id: "default-storage",
    name: "Storage",
    value: {
      buckets: { scratch: { provider: "local" } },
      extra: "kept",
      providers: { local: { http: { bind_address: "127.0.0.1:0" } } },
    },
  });
});

const LOOPBACK_LISTENER = new URL(SCRATCH).host;

await test("listeners off loopback are named with their pid; loopback ones are not", () => {
  assert.deepEqual(
    listenersOffLoopback(
      [
        "p11",
        "f13",
        // lsof's name field: `n` and the address.
        `n${LOOPBACK_LISTENER}`,
        "p12",
        "f15",
        "n*:3111",
        "f16",
        "n[::1]:8080",
        "",
      ].join("\n")
    ),
    ["12 *:3111", "12 [::1]:8080"]
  );
});

const COMPOSE = "/w/a/.iii/engine/.iii/compose";
const CONFIG = ` --config ${COMPOSE}/default/engine-config.yaml`;

await test("the engine is known by a binary called iii, on PATH or at an absolute path, given the config directly", () => {
  const cached = "/srv/u/.cache/iii-workers/iii/0.27.1/iii";
  // macOS: comm is the full path.
  assert.equal(isEngineCommand(cached, `${cached}${CONFIG}`, COMPOSE), true);
  // Linux: comm is the bare name.
  assert.equal(isEngineCommand("iii\n", `${cached}${CONFIG}`, COMPOSE), true);
  assert.equal(isEngineCommand("iii", `iii${CONFIG}`, COMPOSE), true);
  assert.equal(isEngineCommand("/a b/iii", `/a b/iii${CONFIG}`, COMPOSE), true);
});

await test("a process merely named iii, or one that only mentions the config, is not the engine", () => {
  // Another worktree's engine.
  assert.equal(
    isEngineCommand(
      "iii",
      `iii --config /w/b/.iii/engine/.iii/compose/default/x`,
      COMPOSE
    ),
    false
  );
  // iii without this config, such as the compose daemon or a CLI call.
  assert.equal(
    isEngineCommand("iii", "iii --no-update-check compose --up", COMPOSE),
    false
  );
  // Another binary, whatever its arguments say.
  assert.equal(
    isEngineCommand("/usr/bin/notiii", `/usr/bin/notiii${CONFIG}`, COMPOSE),
    false
  );
  assert.equal(
    isEngineCommand("iii-0.27", `/opt/iii-0.27${CONFIG}`, COMPOSE),
    false
  );
  // A shell that names the binary: its executable is sh.
  assert.equal(
    isEngineCommand("/bin/sh", `/bin/sh -c /x/iii${CONFIG}`, COMPOSE),
    false
  );
  assert.equal(isEngineCommand("sleep", `sleep 100${CONFIG}`, COMPOSE), false);
  // The config with nothing before it.
  assert.equal(isEngineCommand("iii", CONFIG.trimStart(), COMPOSE), false);
});
