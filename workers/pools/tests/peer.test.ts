import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Socket } from "node:net";

import { test } from "vitest";

import { peerOptions, refusePeer } from "../src/peer.ts";

const env = {
  POOLS_SOCKET: "/tmp/models.sock",
  POOLS_PEER_UID: "20",
  POOLS_PEER_GID: "30",
};

test("peer options require distinct local and remote users and valid numeric ids", () => {
  assert.deepEqual(peerOptions(env, 10), {
    path: env.POOLS_SOCKET,
    localUid: 10,
    expectUid: 20,
    expectGid: 30,
  });
  for (const local of [undefined, -1, 20, 1.5, 0xff_ff_ff_ff]) {
    assert.throws(() => peerOptions(env, local));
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
      assert.throws(() => peerOptions({ ...env, [field]: value }, 10));
    }
  }
  for (const path of [undefined, "", "file", "/tmp/\0"]) {
    assert.throws(() => peerOptions({ ...env, POOLS_SOCKET: path }, 10));
  }
});

test("the packaged entry checks every peer and contains no development override", async () => {
  const socket = new Socket();
  try {
    assert.equal(await refusePeer(socket), false);
  } finally {
    socket.destroy();
  }
  const source = new URL("../src/", import.meta.url);
  const files = readdirSync(source, {
    recursive: true,
    encoding: "utf-8",
  }).filter((name) => name.endsWith(".ts"));
  const read = (name: string) => readFileSync(new URL(name, source), "utf-8");
  const entry = read("index.ts");
  assert.match(entry, /from "unix-peer"/u);
  assert.match(entry, /require:\s*requirePeerSupport/u);
  assert.match(entry, /verify:\s*verifyPeer/u);
  assert.doesNotMatch(
    files.map(read).join("\n"),
    /UNVERIFIED_PEER|Promise\.resolve\(true\)|=>\s*true\b|return true\b|dev-entry/u
  );
});
