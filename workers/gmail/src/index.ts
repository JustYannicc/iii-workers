// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { changedEvents, receivedEvents } from "./events.ts";
import { forgetting } from "./forgetting.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { threadWatching } from "./thread-watch.ts";
import { workflowLayer } from "./workflows.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Everything a person does in Gmail, for any Google account connected through the connect worker. Search, read, organise, snooze, block, write, schedule and send, and manage filters, labels and settings.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the mail events, the scheduled sends' workflow engine, and the description connect
// needs,
// registered when the worker starts.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(
      functions,
      forgetting,
      receivedEvents.layer,
      threadWatching.layer,
      changedEvents.layer
    ).pipe(
      Layer.provide(settings.layer),
      Layer.provide(workflowLayer({ worker: manifest.name }))
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
