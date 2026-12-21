import { once } from "node:events";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import Path from "node:path";

import { checkStream } from "./helper.ts";

export { requirePeerSupport } from "./helper.ts";

export interface PeerOptions {
  readonly expectGid: number;
  readonly expectUid: number;
  readonly localUid: number;
  readonly path: string;
}

export type AcceptPeer = (socket: Socket) => Promise<boolean>;

const validId = (id: number) =>
  Number.isInteger(id) && id > 0 && id < 4_294_967_295;

const effectiveIdentity = () => ({
  platform: process.platform,
  uid: process.geteuid?.(),
  gid: process.getegid?.(),
  groups: process.getgroups?.(),
});

// Startup and both ends of each connection require the same local identity.
export const validPeerOptions = (
  { path, localUid, expectUid, expectGid }: PeerOptions,
  host = effectiveIdentity()
) =>
  host.platform === "linux" &&
  validId(localUid) &&
  validId(expectUid) &&
  validId(expectGid) &&
  localUid !== expectUid &&
  host.uid === localUid &&
  host.gid === expectGid &&
  host.groups !== undefined &&
  host.groups.every((group) => group === expectGid) &&
  Path.isAbsolute(path) &&
  Path.normalize(path) === path &&
  !path.endsWith("/") &&
  !path.includes("\0") &&
  Buffer.byteLength(path) <= 107;

const usable = (socket: Socket) =>
  !socket.destroyed &&
  !socket.connecting &&
  socket.isPaused() &&
  socket.readable &&
  socket.writable &&
  socket.bytesWritten === 0;

const verify = async (
  socket: Socket,
  options: PeerOptions,
  client: boolean
): Promise<boolean> => {
  try {
    const { path, localUid, expectUid, expectGid } = options;
    if (
      usable(socket) &&
      validPeerOptions({ path, localUid, expectUid, expectGid })
    ) {
      const input = JSON.stringify([
        client,
        path,
        localUid,
        expectUid,
        expectGid,
      ]);
      if ((await checkStream(socket, input)) && usable(socket)) {
        return true;
      }
    }
  } catch {
    // Even a synchronous spawn failure must close the unverified stream.
  }
  socket.destroy();
  return false;
};

/** Server side. Accept paused and attach the parser only on success. */
export const verifyPeer = async (
  socket: Socket,
  options: PeerOptions
): Promise<boolean> => await verify(socket, options, false);

/** Client side. Use the returned stream once. Never reconnect by path. */
export const connectManaged = async (options: PeerOptions): Promise<Socket> => {
  const config = { ...options };
  const unavailable = new Error("Managed service unavailable");
  if (!validPeerOptions(config)) {
    throw unavailable;
  }
  const socket = createConnection({ path: config.path }).pause();
  const destroy = () => {
    socket.destroy();
  };
  socket.once("error", destroy);
  try {
    await once(socket, "connect", { signal: AbortSignal.timeout(2000) });
    if (!(await verify(socket, config, true)) || !usable(socket)) {
      throw unavailable;
    }
    return socket;
  } catch {
    socket.destroy();
    throw unavailable;
  } finally {
    socket.off("error", destroy);
  }
};
