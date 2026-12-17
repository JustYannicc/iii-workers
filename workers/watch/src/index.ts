import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { runwayLive } from "./functions.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Track shared model capacity, forecast shortfalls and report incidents.",
  name: manifest.name,
  version: manifest.version,
});

runMain(serve(runwayLive).pipe(Layer.provide(worker)));
