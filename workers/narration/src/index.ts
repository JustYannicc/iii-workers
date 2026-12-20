// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { implement, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { batchLive } from "./batch.ts";
import { batchesLive } from "./batches.ts";
import { onJob } from "./contracts.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Turns script lines into audio files with exact durations and word timings, one clip per line, in one voice.",
  name: manifest.name,
  version: manifest.version,
});

// The event's own handler returns what it was called with: that is what observers receive.
const onJobLive = implement(onJob, (event) => Effect.succeed(event));

runMain(
  serve(batchLive, onJobLive).pipe(
    Layer.provide(batchesLive),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
