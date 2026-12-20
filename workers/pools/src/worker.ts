import { Layer } from "effect";
import { managedTeam } from "gateway/managed";
import type { AcceptPeer } from "gateway/managed";
import { layer, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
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
  return Layer.mergeAll(serve(statusLive(team)), team.layer).pipe(
    Layer.provide(worker)
  );
};
