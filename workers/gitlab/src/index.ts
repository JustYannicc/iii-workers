// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  forgetting,
  issueEvents,
  mergeRequestEvents,
  pipelineEvents,
} from "./events.ts";
import { functions, watches } from "./functions.ts";
import { itemChanges } from "./items/on-change.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "GitLab merge requests, pipelines and job logs, issues, repositories and search as functions, for any GitLab instance and account connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions and the events on their settings, and the description connect needs, registered at
// start.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(
      functions,
      mergeRequestEvents.layer,
      issueEvents.layer,
      pipelineEvents.layer,
      forgetting,
      itemChanges,
      watches
    ).pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
