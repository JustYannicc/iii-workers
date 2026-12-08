import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  description:
    "Searches, reads, creates, edits, transitions and comments on Jira issues, for any Atlassian account connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    functions.pipe(Layer.provide(settings.layer)),
    service.registered
  ).pipe(Layer.provide(worker))
);
