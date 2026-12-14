// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { answerLive, readPagesLive, searchLive } from "./functions.ts";
import { exa } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Exa's web search, answers with citations and page contents as functions, for any Exa key connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    serve(searchLive, answerLive, readPagesLive).pipe(
      Layer.provide(settings.layer)
    ),
    exa.registered
  ).pipe(Layer.provide(worker))
);
