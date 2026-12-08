import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { workflowLayer } from "./scheduled.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "Searches, reads and sorts a person's Gmail, writes, sends and schedules drafts, and manages filters and settings, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, the scheduled sends' workflow engine, and the description connect needs,
// registered when the worker starts.
runMain(
  Layer.mergeAll(
    functions.pipe(
      Layer.provide(settings.layer),
      Layer.provide(workflowLayer({ worker: manifest.name }))
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
