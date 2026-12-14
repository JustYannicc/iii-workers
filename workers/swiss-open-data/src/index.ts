// The data is public, but a question can say where a person lives or travels, so inputs and
// outputs stay out of the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { settings } from "./settings.ts";
import { sourcesLayer } from "./source.ts";
import { watch } from "./watch.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local
// default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Switzerland's public data: open-data catalogues, public transport in real time, weather and warnings, addresses, holidays and waste collection.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(...functions), watch.layer).pipe(
    Layer.provide(sourcesLayer),
    // What the watch has seen, in iii's state, so a restart does not raise it again.
    Layer.provide(keyValueStore({ scope: "swiss-open-data" })),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
