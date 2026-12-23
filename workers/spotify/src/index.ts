// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Spotify search, library, playlists, listening and playback control as functions, for any Spotify account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
