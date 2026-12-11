import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. Health data is as private as data gets, so payloads stay out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Fitbit and other data in Google's health platform as functions, and that source of the health worker, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
