// The SDK copies every function's input and output into its traces unless this import says not to,
// whatever the environment says. For this worker that would be customers' tickets, conversations
// and files.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Zendesk Support tickets, their conversations, views and search as functions, for any Zendesk account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the ticket event, and the description connect needs, registered when the worker
// starts.
runMain(
  Layer.mergeAll(serve(...functions), events, service.registered).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
