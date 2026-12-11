import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { importSession, importsLayer } from "./imports.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into its traces, and reads this each time it
// does. For this worker that would be a person's health history.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description: "Imports an Apple Health export once into the health worker.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(...functions).pipe(
    Layer.provide(importsLayer()),
    Layer.provide(importSession.layer),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
