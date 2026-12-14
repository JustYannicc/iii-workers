// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { notifyLive } from "./send.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Tells the person something on a chat they already read, with a title, a body, how urgent it is, a link and actions.",
  name: manifest.name,
  version: manifest.version,
});

runMain(serve(notifyLive).pipe(Layer.provide(worker)));
