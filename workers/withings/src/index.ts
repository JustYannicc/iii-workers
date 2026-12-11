import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into the engine's traces, and reads this each
// time it does. For this worker that would be a person's weight, heart rate and nights.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Withings sleep mats, scales and watches as functions, and the Withings source of the health worker, for any Withings account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
