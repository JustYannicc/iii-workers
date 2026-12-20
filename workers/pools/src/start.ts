import type { Layer } from "effect";
import { socketDoor } from "gateway/managed";
import type { AcceptPeer } from "gateway/managed";
import { requirePeerSupport, verifyPeer } from "unix-peer";

import { peerOptions } from "./peer.ts";
import { poolsWorker } from "./worker.ts";

export interface PeerSupport {
  readonly require: () => void;
  readonly verify: (
    socket: Parameters<AcceptPeer>[0],
    options: ReturnType<typeof peerOptions>
  ) => Promise<boolean>;
}

const linuxPeerSupport: PeerSupport = {
  require: requirePeerSupport,
  verify: verifyPeer,
};

// The check sees exactly the options read at startup, never later values.
export const bindPeer =
  (
    options: ReturnType<typeof peerOptions>,
    verify: PeerSupport["verify"]
  ): AcceptPeer =>
  async (socket) =>
    await verify(socket, options);

// Configuration and peer support are checked before the worker binds its
// socket or registers anything: a failure here stops startup.
export const startPools = (
  env: NodeJS.ProcessEnv,
  uid: number | undefined,
  peer: PeerSupport = linuxPeerSupport,
  build: typeof poolsWorker = poolsWorker,
  host?: Parameters<typeof peerOptions>[2]
): Layer.Layer<never, unknown> => {
  const options = peerOptions(env, uid, host);
  peer.require();
  const door = socketDoor(options.path, bindPeer(options, peer.verify));
  return build(door);
};
