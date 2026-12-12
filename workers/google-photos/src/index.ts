// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { library, service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "Lets a person pick photos and videos from Google Photos and reads what they picked, and keeps albums of its own, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the two descriptions connect needs (the Picker and the Library live on
// different origins), registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    service.registered,
    library.registered
  ).pipe(Layer.provide(worker))
);
