import type { Layer } from "effect";
import { hasManagedSettings, socketDoor } from "gateway/managed";
import type { AcceptPeer, ManagedStartupReporter } from "gateway/managed";
import { serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { requirePeerSupport, verifyPeer } from "unix-peer";

import { peerOptions } from "./peer.ts";
import { socketStatus } from "./socket-status.ts";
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
  host?: Parameters<typeof peerOptions>[2],
  reportRefusal?: ManagedStartupReporter
): Layer.Layer<never, unknown, IIIWorker> => {
  if (!hasManagedSettings(env)) {
    return serve(statusLive(undefined));
  }
  let options: ReturnType<typeof peerOptions>;
  try {
    options = peerOptions(env, uid, host);
    peer.require();
  } catch (error) {
    reportRefusal?.(72);
    throw error;
  }
  let launch: ReturnType<typeof readLaunch> | undefined;
  try {
    if (env.POOL_SUPERVISION_FILE !== undefined) {
      launch = readLaunch(env.POOL_SUPERVISION_FILE);
    }
  } catch (error) {
    reportRefusal?.(71);
    throw error;
  }
  const door = socketDoor(
    options.path,
    bindPeer(options, peer.verify),
    reportRefusal,
    socketStatus(launch)
  );
  if (!launch) {
    return build(door);
  }
  const { previous } = launch;
  return build({
    ...door,
    read: (settings) => ({ ...door.read(settings), previous }),
  });
};
