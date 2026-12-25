// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { fileEvents, forgetting } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Finds, reads and manages files in a person's Google Drive (sharing, comments, approvals, versions, shared drives), across every Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the file event, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(functions, fileEvents.layer, forgetting).pipe(
      Layer.provide(settings.layer)
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
