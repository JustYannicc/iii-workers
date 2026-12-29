// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { tokenAccounts } from "atlassian";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { events } from "./events.ts";
import { functions } from "./functions.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Jira Cloud for any Atlassian account connected through connect. Issues, comments, worklogs, attachments, filters, boards, sprints, dashboards and projects, and every documented Jira and Jira Software operation as a typed function.",
  name: manifest.name,
  version: manifest.version,
});

// The functions and the event on their settings, and the description connect needs, registered at start.
runMain(
  Layer.mergeAll(
    Layer.mergeAll(functions, events).pipe(Layer.provide(settings.layer)),
    service.registered,
    // The one service all three products' workers send a token's requests through.
    tokenAccounts.registered
  ).pipe(Layer.provide(worker))
);
