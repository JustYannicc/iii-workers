import { Effect, Layer } from "effect";
import { auditService, managedTeam } from "gateway/managed";
import type { ManagedDoor } from "gateway/managed";
import type { IIIWorker } from "iii-effect";
import { layer, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { issuer, submit } from "./capture/issuer.ts";
import { statusLive } from "./status.ts";

export const worker = layer({
  connections: manifest.connections,
  description:
    "Serves team model traffic for Account Pools on a private socket, behind the ordinary Gateway.",
  name: manifest.name,
  version: manifest.version,
});

export const poolsWorker = (door: ManagedDoor) =>
  Layer.unwrap(
    Effect.gen(function* startTeam() {
      const engine = yield* Effect.context<IIIWorker>();
      const capture = issuer(process.env, (input) =>
        submit(input).pipe(Effect.provide(engine))
      );
      const audit = auditService(engine);
      const team = managedTeam(door, (owner, config) =>
        Effect.all([capture(owner, config), audit(owner, config)], {
          concurrency: "unbounded",
          discard: true,
        })
      );
      return Layer.mergeAll(serve(statusLive(team)), team.layer);
    })
  );
