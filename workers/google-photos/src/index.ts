// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns file names, captions, album titles and Drive file
// names from a person's account, so it keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { library, service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Google Photos behind the photos layer, and what only Google has, such as picking photos and videos, albums with enrichments and the person's Takeout archives, for any Google account connected through the connect worker.",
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
