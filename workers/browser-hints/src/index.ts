// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { advice } from "./hooks.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Points agents to installed functions when they open a website, while leaving the browser available.",
  name: manifest.name,
  version: manifest.version,
});

runMain(advice.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
