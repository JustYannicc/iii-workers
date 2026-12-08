import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into its traces, and reads this each time it
// does. For this worker that would be customers' tickets, conversations and files.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Zendesk Support tickets, their conversations, views and search as functions, for any Zendesk account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(serve(...functions), service.registered).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
