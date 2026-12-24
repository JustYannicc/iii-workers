// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (their
// subscriptions, playlists and likes), so it keeps payloads out.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions, heldFunctions } from "./functions.ts";
import { manage, service } from "./service.ts";
import { settings } from "./settings.ts";
import { uploadEvents, forgetting } from "./watch.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Reads and changes a person's YouTube subscriptions, playlists and liked videos, and serves YouTube behind the watching layer, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions (those that send in the person's name or spend their money, with their
// describe functions), the two events with the poll behind them, and the two descriptions
// connect needs (reading, and changing), registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions,
    heldFunctions,
    uploadEvents.layer,
    forgetting,
    service.registered,
    manage.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
