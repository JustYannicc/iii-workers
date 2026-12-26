// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Every operation of Confluence Cloud's REST APIs as a function, with pages, blog posts and comments read and written as text, for any Atlassian account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions and the events on their settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(functions, events).pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
