import { Effect, Layer } from "effect";
import { auditService, managedTeam } from "gateway/managed";
import type { ManagedDoor } from "gateway/managed";
import type { IIIWorker } from "iii-effect";
import { layer, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { issuer, submit } from "./capture/issuer.ts";
import { observeWriter } from "./observe-writer.ts";
import { withQuota } from "./quota.ts";
import { publishSamplingMode, samplingMode } from "./sampling-mode.ts";
import { statusLive } from "./status.ts";

export const worker = layer({
  connections: manifest.connections,
  description:
    "Serves team model traffic for Account Pools on a private socket, behind the ordinary Gateway.",
  name: manifest.name,
  version: manifest.version,
});

export const poolsWorker = (
  door: ManagedDoor,
  entry = new URL("index.ts", import.meta.url),
  observe = observeWriter
) =>
  Layer.unwrap(
    Effect.gen(function* startTeam() {
      const engine = yield* Effect.context<IIIWorker>();
      const capture = issuer(process.env, (input) =>
        submit(input).pipe(Effect.provide(engine))
      );
      const observations = withQuota(capture, entry);
      const mode = publishSamplingMode(samplingMode(process.env));
      const audit = auditService(engine);
      const team = managedTeam(
        door,
        (owner, config) =>
          Effect.all(
            [
              mode(owner, config),
              observations(owner, config),
              audit(owner, config),
            ],
            {
              concurrency: "unbounded",
              discard: true,
            }
          ),
        (file) =>
          observe(file).pipe(
            Effect.map((signals) => ({ ...signals, availabilityEntry: entry }))
          )
      );
      return Layer.mergeAll(serve(statusLive(team)), team.layer);
    })
  );
