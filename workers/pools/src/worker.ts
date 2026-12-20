import { Layer } from "effect";
import { managedTeam, statusHolder } from "gateway/managed";
import type { AcceptPeer } from "gateway/managed";
import { layer, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { refusePeer } from "./peer.ts";
import type { peerOptions } from "./peer.ts";
import { statusLive } from "./status.ts";

export const poolsWorker = (
  acceptPeer: AcceptPeer,
  options: ReturnType<typeof peerOptions>
) => {
  const worker = layer({
    connections: manifest.connections,
    description:
      "Serves team model traffic for Account Pools on a private socket, behind the ordinary Gateway.",
    name: manifest.name,
    version: manifest.version,
  });
  const team = managedTeam(acceptPeer, options.path);
  // A listener that can accept nobody must never advertise readiness.
  const status = acceptPeer === refusePeer ? statusHolder() : team.status;
  return Layer.mergeAll(serve(statusLive({ status })), team.layer).pipe(
    Layer.provide(worker)
  );
};
