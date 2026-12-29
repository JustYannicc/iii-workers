// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { guard, layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { machineLayer } from "./machine.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A home as functions, whatever runs it: areas, devices, states, actions, history, change events, scenes, media, vacuums and appliances, from every backend behind it.",
  name: manifest.name,
  version: manifest.version,
});

// Every function asks the rules before it runs (guard): acting functions say they write.
runMain(
  functions.pipe(
    Layer.provide(settings.layer),
    Layer.provide(machineLayer),
    Layer.provide(guard()),
    Layer.provide(worker)
  )
);
