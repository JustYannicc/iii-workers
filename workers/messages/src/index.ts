// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { hub } from "./hub.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "One door to a person's own chats on every network, with each network a backend behind it.",
  name: manifest.name,
  version: manifest.version,
});

// What the hub serves, and its message history as MESSAGES_DATABASE says (hub.ts).
runMain(hub.pipe(Layer.provide(settings.layer), Layer.provide(worker)));
