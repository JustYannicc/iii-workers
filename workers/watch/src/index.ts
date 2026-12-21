import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { runwayLive } from "./functions.ts";
import { monitoring } from "./runtime.ts";
import { offlineStatus } from "./status.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Track shared model capacity, forecast shortfalls and report incidents.",
  name: manifest.name,
  version: manifest.version,
});

const config = process.env.POOL_WATCH_CONFIG_FILE;
runMain(
  Layer.merge(
    serve(runwayLive),
    config === undefined ? serve(offlineStatus) : monitoring(config)
  ).pipe(Layer.provide(worker))
);
