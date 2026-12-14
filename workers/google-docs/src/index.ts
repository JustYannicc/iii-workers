// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { allHandlers } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Reads, creates and edits a person's Google Docs, comments and suggestions included, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings, and the description connect needs, registered when the worker
// starts.
runMain(
  Layer.mergeAll(
    serve(...allHandlers).pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
