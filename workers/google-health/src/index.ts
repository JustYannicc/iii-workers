// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { SERVICES } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Fitbit and other data in Google's health platform as functions to read and log, and that source of the health worker, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the descriptions connect needs (reading, and each service a person turns on
// by itself), registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    ...SERVICES.map((each) => each.registered)
  ).pipe(Layer.provide(worker))
);
