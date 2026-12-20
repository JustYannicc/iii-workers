import assert from "node:assert/strict";
import { Socket } from "node:net";

import { Layer } from "effect";
import * as managed from "gateway/managed";
import { test, vi } from "vitest";

import { bindPeer, startPools } from "../src/start.ts";
import { linuxPeer } from "./linux-peer.ts";

const env = {
  POOLS_SOCKET: "/run/managed/worker.sock",
  POOLS_PEER_UID: "10003",
  POOLS_PEER_GID: "10004",
};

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
        host
      ),
    /unsupported/u
  );
  assert.equal(built, 0);
  assert.equal(verified, 0);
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
    const [call] = create.mock.calls;
    assert.ok(call);
    assert.equal(call[0], env.POOLS_SOCKET);
    assert.equal(await call[1](socket), false);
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
