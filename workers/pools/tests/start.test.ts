import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer } from "effect";
import * as managed from "gateway/managed";
import { call, testLayer } from "iii-effect";
import { test, vi } from "vitest";

import { status } from "../src/contracts.ts";
import { bindPeer, startPools } from "../src/start.ts";
import { linuxPeer } from "./linux-peer.ts";

const env = {
  POOLS_SOCKET: "/run/managed/worker.sock",
  POOLS_PEER_UID: "10003",
  POOLS_PEER_GID: "10004",
};

const unusedPeer = {
  require: () => assert.fail("checked peer support"),
  verify: async () => await Promise.resolve(false),
};

test("an unconfigured worker serves stopped without a socket or team runtime", async () => {
  const door = vi.spyOn(managed, "socketDoor");
  const runtime = vi.spyOn(managed, "managedTeam");
  try {
    const services = startPools(
      { III_WORKER_NAME: "pools", POOL_SIZE: "4" },
      undefined,
      unusedPeer
    );
    const worker = services.pipe(
      Layer.provideMerge(testLayer({ name: "pools" }))
    );
    const result = await Effect.runPromise(
      call(status, {}).pipe(Effect.provide(worker))
    );
    assert.deepEqual(result, { protocol: 1, ready: false, reason: "stopped" });
    assert.equal(door.mock.calls.length, 0);
    assert.equal(runtime.mock.calls.length, 0);
  } finally {
    door.mockRestore();
    runtime.mockRestore();
  }
});

test.each([
  ...Object.entries(env),
  ["POOLS_SOCKET", ""],
  ["POOLS_PEER_GID", ""],
  ["POOLS_PEER_UID", ""],
  ["POOLS_UNUSED", "1"],
  ["POOL_NAME", "example"],
  ["POOL_LEASE_MS", ""],
  ["POOL_SUPERVISION_FILE", ""],
  ["ACCESS_PORT", "39871"],
  ["GATEWAY_MODE", "team"],
  ["EVENTS_ADMIN_KEY_FILE", "/run/admin"],
])("a lone %s refuses startup before the peer check", (name, value) => {
  assert.equal(managed.hasManagedSettings({ [name]: value }), true);
  assert.throws(() => startPools({ [name]: value }, 10_002, unusedPeer), {
    message: "Invalid pools peer configuration",
  });
});

test("invalid configuration refuses before peer support is checked", () => {
  const host = linuxPeer(10_002, 10_004);
  let required = 0;
  const peer = {
    require: () => {
      required += 1;
    },
    verify: async () => await Promise.resolve(true),
  };
  assert.throws(() =>
    startPools({ ...env, POOLS_PEER_UID: "x" }, 10_002, peer, undefined, host)
  );
  assert.throws(() => startPools(env, 10_003, peer, undefined, host));
  assert.throws(() =>
    startPools(
      { ...env, POOLS_SOCKET: "relative" },
      10_002,
      peer,
      undefined,
      host
    )
  );
  assert.equal(required, 0);
});

test("missing peer support stops startup before the worker is built", () => {
  const host = linuxPeer(10_002, 10_004);
  let built = 0;
  let verified = 0;
  const refusals: number[] = [];
  const peer = {
    require: () => {
      throw new Error("unsupported");
    },
    verify: async () => {
      verified += 1;
      return await Promise.resolve(true);
    },
  };
  assert.throws(
    () =>
      startPools(
        env,
        10_002,
        peer,
        () => {
          built += 1;
          return Layer.empty;
        },
        host,
        (code) => {
          refusals.push(code);
        }
      ),
    /unsupported/u
  );
  assert.equal(built, 0);
  assert.equal(verified, 0);
  assert.deepEqual(refusals, [72]);
});

test("a declared invalid launch refuses before building the worker", () => {
  const refusals: number[] = [];
  assert.throws(
    () =>
      startPools(
        { ...env, POOL_SUPERVISION_FILE: "relative" },
        10_002,
        { ...unusedPeer, require: () => {} },
        () => assert.fail("unexpected worker"),
        linuxPeer(10_002, 10_004),
        (code) => {
          refusals.push(code);
        }
      ),
    /Invalid managed supervision file/u
  );
  assert.deepEqual(refusals, [71]);
});

test("a supervised worker keeps the runtime startup refusal reporter", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "pools-launch-"));
  const file = path.join(directory, "supervision.json");
  const report = vi.fn<managed.ManagedStartupReporter>();
  try {
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        runSequence: 3,
        launchOrdinal: 0,
        previous: null,
      }),
      { mode: 0o400 }
    );
    const built: managed.ManagedDoor[] = [];
    startPools(
      { ...env, POOL_SUPERVISION_FILE: file },
      10_002,
      { ...unusedPeer, require: () => {} },
      (door) => {
        built.push(door);
        return Layer.empty;
      },
      linuxPeer(10_002, 10_004),
      report
    );
    assert.equal(built[0]?.reportRefusal, report);
    assert.equal(report.mock.calls.length, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("each connection is checked against the options read at startup", async () => {
  const seen: unknown[] = [];
  const accept = bindPeer(
    {
      path: env.POOLS_SOCKET,
      localUid: 10_002,
      expectUid: 10_003,
      expectGid: 10_004,
    },
    async (_socket, options) => {
      seen.push(options);
      return await Promise.resolve(false);
    }
  );
  assert.equal(await accept(new Socket()), false);
  assert.deepEqual(seen, [
    {
      path: env.POOLS_SOCKET,
      localUid: 10_002,
      expectUid: 10_003,
      expectGid: 10_004,
    },
  ]);
});

test("startup binds the verified peer and path to the selected door", async () => {
  const create = vi.spyOn(managed, "socketDoor");
  const host = linuxPeer(10_002, 10_004);
  const verified: unknown[] = [];
  const built: managed.ManagedDoor[] = [];
  const socket = new Socket();
  try {
    startPools(
      env,
      10_002,
      {
        require: () => {
          /* The test exercises selection without the native helper. */
        },
        verify: async (stream, options) => {
          assert.equal(stream, socket);
          verified.push(options);
          return await Promise.resolve(false);
        },
      },
      (door) => {
        built.push(door);
        return Layer.empty;
      },
      host
    );
    const [selection] = create.mock.calls;
    assert.ok(selection);
    assert.equal(selection[0], env.POOLS_SOCKET);
    assert.equal(await selection[1](socket), false);
    assert.deepEqual(verified, [
      {
        path: env.POOLS_SOCKET,
        localUid: 10_002,
        expectUid: 10_003,
        expectGid: 10_004,
      },
    ]);
    assert.equal(built.length, 1);
    assert.equal(built[0], create.mock.results[0]?.value);
  } finally {
    socket.destroy();
    create.mockRestore();
  }
});
