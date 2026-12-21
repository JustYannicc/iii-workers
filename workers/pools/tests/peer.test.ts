import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import * as managed from "gateway/managed";
import { testLayer } from "iii-effect";
import { test, vi } from "vitest";

import { peerOptions } from "../src/peer.ts";
import { poolsWorker } from "../src/worker.ts";
import { linuxPeer } from "./linux-peer.ts";

const host = linuxPeer(10, 30);
const env = {
  POOLS_SOCKET: "/tmp/models.sock",
  POOLS_PEER_UID: "20",
  POOLS_PEER_GID: "30",
};

test("peer options require distinct local and remote users and valid numeric ids", () => {
  assert.deepEqual(peerOptions(env, 10, host), {
    path: env.POOLS_SOCKET,
    localUid: 10,
    expectUid: 20,
    expectGid: 30,
  });
  for (const local of [-1, 20, 1.5, 0xff_ff_ff_ff]) {
    assert.throws(() => peerOptions(env, local, linuxPeer(local, 30)));
  }
  for (const field of ["POOLS_PEER_UID", "POOLS_PEER_GID"]) {
    for (const value of [
      undefined,
      "",
      "1e3",
      " 1",
      "01",
      "-1",
      "1.0",
      "4294967295",
      "9007199254740993",
    ]) {
      assert.throws(() => peerOptions({ ...env, [field]: value }, 10, host));
    }
  }
  for (const path of ["", "file", "/tmp/\0"]) {
    assert.throws(() => peerOptions({ ...env, POOLS_SOCKET: path }, 10, host));
  }
});

test("startup refuses a missing socket path", () => {
  assert.throws(
    () => peerOptions({ ...env, POOLS_SOCKET: undefined }, 10, host),
    {
      message: "Invalid pools peer configuration",
    }
  );
});

test("startup refuses a missing local uid", () => {
  assert.throws(() => peerOptions(env, undefined, host), {
    message: "Invalid pools peer configuration",
  });
});

test("startup requires Linux and the process effective uid", () => {
  assert.throws(() => peerOptions(env, 10, { ...host, platform: "darwin" }));
  assert.throws(() => peerOptions(env, 10, linuxPeer(11, 30)));
});

test("startup refuses a supplementary group outside the peer group", () => {
  assert.deepEqual(
    peerOptions(env, 10, linuxPeer(10, 30, [30])),
    peerOptions(env, 10, host)
  );
  assert.throws(() => peerOptions(env, 10, linuxPeer(10, 30, [30, 31])), {
    message: "Invalid pools peer configuration",
  });
});

test("startup refuses an unavailable group list", () => {
  assert.throws(() => peerOptions(env, 10, { ...host, groups: undefined }), {
    message: "Invalid pools peer configuration",
  });
});

test.each([
  ["root peer", 0, 30, 10, 30],
  ["root group", 20, 0, 10, 0],
  ["root worker", 20, 30, 0, 30],
  ["different effective group", 20, 30, 10, 31],
] as const)("startup refuses %s", (_, uid, gid, local, egid) => {
  assert.throws(() =>
    peerOptions(
      { ...env, POOLS_PEER_UID: String(uid), POOLS_PEER_GID: String(gid) },
      local,
      linuxPeer(local, egid)
    )
  );
});

test.each([
  "/tmp//models.sock",
  "/tmp/./models.sock",
  "/tmp/a/../models.sock",
  "/tmp/models.sock/",
  `/${"x".repeat(107)}`,
])("startup refuses malformed path %s", (path) => {
  assert.throws(() => peerOptions({ ...env, POOLS_SOCKET: path }, 10, host));
});

const accept = async () => await Promise.resolve(false);
test("the worker passes the selected door unchanged to managedTeam", async () => {
  const door = managed.socketDoor(env.POOLS_SOCKET, accept);
  const build = vi.spyOn(managed, "managedTeam");
  try {
    // The selected socket needs managed configuration, absent here.
    const result = await Effect.runPromiseExit(
      Effect.scoped(
        Layer.build(
          poolsWorker(door).pipe(Layer.provide(testLayer({ name: "pools" })))
        )
      )
    );
    assert.equal(result._tag, "Failure");
    assert.ok(build.mock.calls[0]?.[1]);
    assert.equal(build.mock.calls.length, 1);
    assert.equal(build.mock.calls[0]?.[0], door);
  } finally {
    build.mockRestore();
  }
});
