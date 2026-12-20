import { Layer } from "effect";
import { managedTeam } from "gateway/managed";
import type { ManagedDoor } from "gateway/managed";
import { layer, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { statusLive } from "./status.ts";

export const poolsWorker = (door: ManagedDoor) => {
  const worker = layer({
    connections: manifest.connections,
    description:
      "Serves team model traffic for Account Pools on a private socket, behind the ordinary Gateway.",
    name: manifest.name,
    version: manifest.version,
  });
  const team = managedTeam(door);
  return Layer.mergeAll(serve(statusLive(team)), team.layer).pipe(
    Layer.provide(worker)
  );
};
