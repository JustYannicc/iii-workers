import type { Layer } from "effect";
import { hasManagedSettings, socketDoor } from "gateway/managed";
import type { AcceptPeer } from "gateway/managed";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { requirePeerSupport, verifyPeer } from "unix-peer";

import { peerOptions } from "./peer.ts";
import { statusLive } from "./status.ts";
import { readLaunch } from "./supervision.ts";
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

// Only a completely unconfigured worker can register without peer support.
export const startPools = (
  env: NodeJS.ProcessEnv,
  uid: number | undefined,
  peer: PeerSupport = linuxPeerSupport,
  build: typeof poolsWorker = poolsWorker,
  host?: Parameters<typeof peerOptions>[2]
): Layer.Layer<never, unknown, IIIWorker> => {
  if (!hasManagedSettings(env) && env.POOL_SUPERVISION_FILE === undefined) {
    return serve(statusLive(undefined));
  }
  const options = peerOptions(env, uid, host);
  peer.require();
  const door = socketDoor(options.path, bindPeer(options, peer.verify));
  if (env.POOL_SUPERVISION_FILE === undefined) {
    return build(door);
  }
  const { previous } = readLaunch(env.POOL_SUPERVISION_FILE);
  return build({
    open: door.open,
    read: (settings) => ({ ...door.read(settings), previous }),
  });
};
