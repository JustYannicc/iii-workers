import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions, heldFunctions } from "./functions.ts";
import { manage, service } from "./service.ts";
import { settings } from "./settings.ts";
import { onLiveLive, onUploadLive, watch } from "./tick.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns what it reads from a person's account (their
// subscriptions, playlists and likes), so it keeps payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Reads and changes a person's YouTube subscriptions, playlists and liked videos, and serves YouTube behind the watching layer, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions (those that send in the person's name or spend their money, with their
// describe functions), the look behind the events, and the two descriptions connect needs
// (reading, and changing), registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions,
    heldFunctions,
    serve(onUploadLive, onLiveLive),
    watch.layer,
    service.registered,
    manage.registered
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
