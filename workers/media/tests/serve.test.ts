import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import type { SpawnSyncReturns } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Schema } from "effect";
import { afterAll, beforeAll, test } from "vitest";

import { guardProxy } from "../container/guard/proxy.ts";

const folder = mkdtempSync(path.join(tmpdir(), "guard-"));
afterAll(() => {
  rmSync(folder, { force: true, recursive: true });
});

const offline = {
  III_URL: "ws://127.0.0.1:9",
  III_ENGINE_WS_URL: "ws://127.0.0.1:9",
};

const serveOnce = (socket: string, fd: number | "ignore", args: string[]) =>
  spawnSync(process.execPath, ["tests/guard-child.ts", ...args], {
    encoding: "utf-8",
    env: { ...offline, LISTEN_FDS: "1", TEST_SOCKET: socket },
    stdio: ["ignore", "pipe", "pipe", fd],
    timeout: 5000,
  });

const served = (children: SpawnSyncReturns<string>[]) => {
  assert.equal(children.length, 2);
  for (const child of children) {
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stderr, "");
    assert.equal(child.stdout, "");
  }
};

// Node exposes the descriptor of a listening Unix socket on its handle.
const descriptor = Schema.decodeUnknownSync(
  Schema.Struct({ _handle: Schema.Struct({ fd: Schema.Int }) })
);
const inherited: SpawnSyncReturns<string>[] = [];
const ready = path.join(folder, "ready");
const inodes: number[] = [];

beforeAll(async () => {
  const socket = path.join(folder, "manager.sock");
  const server = createServer().listen(socket);
  try {
    await once(server, "listening");
    const { fd } = descriptor(server)._handle;
    inodes.push(statSync(socket).ino);
    inherited.push(
      serveOnce(socket, fd, [
        "--socket-fd",
        "3",
        "--ready",
        ready,
        "--connections",
        "2",
      ]),
      serveOnce(socket, fd, ["--socket-fd", "3"])
    );
    inodes.push(statSync(socket).ino);
  } finally {
    server.close();
  }
});

test("two successive guards serve the same listener passed as descriptor 3", () => {
  served(inherited);
  assert.ok(existsSync(ready));
  assert.equal(inodes[0], inodes[1]);
});

const owned: SpawnSyncReturns<string>[] = [];
const stale = path.join(folder, "stale.sock");
beforeAll(() => {
  const args = ["--socket", stale, "--ready", `${stale}.ready`];
  owned.push(serveOnce(stale, "ignore", args));
  assert.ok(statSync(stale).isSocket());
  owned.push(serveOnce(stale, "ignore", args));
});

test("a guard that owns its path can replace its stale socket", () => {
  served(owned);
});

const fdArgs = ["--socket-fd", "3"];
const cases: [string[], RegExp, Record<string, string>?][] = [
  [[], /exactly one/u],
  [[...fdArgs, "--socket", "x"], /exactly one/u],
  [[...fdArgs, "--forward", "x"], /exactly one/u],
  [["--socket-fd", "4"], /must be 3/u],
  [fdArgs, /LISTEN_FDS/u, { LISTEN_FDS: "2" }],
  [fdArgs, /LISTEN_PID/u, { LISTEN_PID: "0" }],
  [[...fdArgs, "--allow-private"], /allow-private/u],
  [["--socket", "x"], /--ready/u],
  [[...fdArgs, "--connections", "0"], /positive integer/u],
];
const refused: [SpawnSyncReturns<string>, RegExp][] = [];
beforeAll(() => {
  for (const [args, why, env] of cases) {
    const child = spawnSync(
      process.execPath,
      ["container/guard/serve.ts", ...args],
      {
        encoding: "utf-8",
        env: { ...offline, ...env },
        timeout: 5000,
      }
    );
    refused.push([child, why]);
  }
});

test("the guard refuses ambiguous listeners and descriptors for another service", () => {
  assert.equal(refused.length, cases.length);
  for (const [child, why] of refused) {
    assert.equal(child.status, 2);
    assert.match(child.stderr, why);
  }
});

test("the guard caps connections at 64 unless given another limit", () => {
  assert.equal(guardProxy({ allowPrivate: false }).maxConnections, 64);
  assert.equal(
    guardProxy({ allowPrivate: false, connections: 2 }).maxConnections,
    2
  );
});
