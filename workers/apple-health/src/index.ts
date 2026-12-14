// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { importSession, importsLayer } from "./imports.ts";
import { exportReadsLayer } from "./scan.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Imports an Apple Health export into the health worker and reads what the layer has no kind for from the export.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(...functions).pipe(
    Layer.provide(importsLayer()),
    Layer.provide(exportReadsLayer),
    Layer.provide(importSession.layer),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
