import { Socket } from "node:net";

import { expect, it } from "vitest";

import {
  connectManaged,
  requirePeerSupport,
  validPeerOptions,
  verifyPeer,
} from "../src/index.ts";
import type { AcceptPeer } from "../src/index.ts";

const localUid = process.geteuid?.() ?? 10_002;
const options = {
  expectGid: process.getegid?.() ?? 10_004,
  expectUid: localUid + 1,
  localUid,
  path: "/run/managed/worker.sock",
};

const accept: AcceptPeer = async (socket) => await verifyPeer(socket, options);

it("allows only the peer group in the supplementary group list", () => {
  const uid = 10_002;
  const gid = 10_004;
  const peer = { ...options, localUid: uid, expectUid: 10_003, expectGid: gid };
  const valid = (groups: number[] | undefined) =>
    validPeerOptions(peer, { platform: "linux", uid, gid, groups });
  expect(valid([])).toBe(true);
  expect(valid([gid])).toBe(true);
  expect(valid([gid, gid])).toBe(true);
  expect(valid([gid, gid + 1])).toBe(false);
  expect(valid(undefined)).toBe(false);
});

it("requires a working Linux peer probe at managed startup", () => {
  let failure: unknown;
  try {
    requirePeerSupport();
  } catch (error) {
    failure = error;
  }
  expect(failure).toEqual(
    process.platform === "linux"
      ? undefined
      : new Error("Linux Unix socket peer verification unavailable")
  );
});

it("closes an already closed or flowing stream without writing", async () => {
  const streams = [new Socket().destroy(), new Socket().resume()];
  expect(await Promise.all(streams.map(accept))).toStrictEqual([false, false]);
  for (const stream of streams) {
    expect(stream.destroyed).toBe(true);
    expect(stream.bytesWritten).toBe(0);
  }
});

it.each([
  { expectUid: localUid },
  { expectUid: 0 },
  { expectGid: -1 },
  { expectUid: 1.5 },
  { localUid: 4_294_967_295 },
  { path: "relative.sock" },
  { path: "/run/../worker.sock" },
  { path: "/run/worker.sock\0extra" },
  { path: `/${"é".repeat(54)}` },
])("rejects invalid configuration %j", async (change) => {
  const invalid = { ...options, ...change };
  await expect(connectManaged(invalid)).rejects.toThrow(
    "Managed service unavailable"
  );
  const socket = new Socket().pause();
  expect(await verifyPeer(socket, invalid)).toBe(false);
  expect(socket.destroyed).toBe(true);
});
