// What holds the sync server's port: a server a killed worker left behind is stopped, anything
// else is named and left alone.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { Effect, Option, Schema } from "effect";
import { waitFor } from "iii-effect";

import {
  holderOf,
  pidfileOf,
  rememberPidNow,
  stopLeftover,
} from "../src/held.ts";
import { machine, pythonCommand } from "../src/machine.ts";
import { needs, pythonMissing } from "./python-env.ts";

const Bound = Schema.Struct({ port: Schema.Int });
const portOf = (server: Server) =>
  Schema.decodeUnknownSync(Bound)(server.address()).port;

const freePort = async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = portOf(probe);
  probe.close();
  await once(probe, "close");
  return port;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

await test("a port held by another program is named, and that program is left alone", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "anki-held-"));
  const held = createServer().listen(0, "127.0.0.1");
  await once(held, "listening");
  const port = portOf(held);
  try {
    // A pidfile naming a live process that is not a sync server: the test runner.
    assert.equal(rememberPidNow(folder, process.ppid), null);
    assert.deepEqual(
      await Effect.runPromise(stopLeftover(folder)),
      Option.none()
    );
    assert.ok(alive(process.ppid));
    const holder = await Effect.runPromise(holderOf("127.0.0.1", port));
    assert.equal(holder.held, true);
    assert.deepEqual(holder.held && holder.pid, Option.some(process.pid));
    held.close();
    await once(held, "close");
    assert.deepEqual(await Effect.runPromise(holderOf("127.0.0.1", port)), {
      held: false,
    });
  } finally {
    held.close();
    rmSync(folder, { force: true, recursive: true });
  }
});

await test("a listener on every interface holds the port for loopback too", async () => {
  // On macOS a bind at 127.0.0.1 would succeed beside it; the devices would reach this one.
  const everywhere = createServer().listen(0, "0.0.0.0");
  await once(everywhere, "listening");
  const port = portOf(everywhere);
  try {
    const holder = await Effect.runPromise(holderOf("127.0.0.1", port));
    assert.equal(holder.held, true);
    assert.deepEqual(holder.held && holder.pid, Option.some(process.pid));
  } finally {
    everywhere.close();
    await once(everywhere, "close");
  }
});

/** A sync server started the way the worker starts one, then left behind, its pid kept. */
const leftoverServer = async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "anki-leftover-"));
  const port = await freePort();
  const [command, args] = pythonCommand(machine().python, [
    "-m",
    "anki.syncserver",
  ]);
  const server = spawn(command, args, {
    env: {
      ...process.env,
      SYNC_BASE: path.join(folder, "server"),
      SYNC_HOST: "127.0.0.1",
      SYNC_PORT: String(port),
      SYNC_USER1: "left:behind",
    },
    stdio: "ignore",
  });
  await once(server, "spawn");
  const pid = server.pid ?? 0;
  rememberPidNow(folder, pid);
  await Effect.runPromise(
    waitFor(
      "the leftover server to listen",
      holderOf("127.0.0.1", port).pipe(Effect.map((holder) => holder.held))
    )
  );
  return { folder, pid, port, server };
};

await needs(
  "a sync server a killed worker left behind is stopped at the next start",
  pythonMissing(),
  async () => {
    const leftover = await leftoverServer();
    await test("a sync server a killed worker left behind is stopped at the next start", async () => {
      try {
        assert.deepEqual(
          await Effect.runPromise(stopLeftover(leftover.folder)),
          Option.some(leftover.pid)
        );
        assert.ok(!alive(leftover.pid));
        assert.deepEqual(
          await Effect.runPromise(holderOf("127.0.0.1", leftover.port)),
          { held: false }
        );
        assert.equal(existsSync(pidfileOf(leftover.folder)), false);
      } finally {
        leftover.server.kill("SIGKILL");
        rmSync(leftover.folder, { force: true, recursive: true });
      }
    });
  }
);
