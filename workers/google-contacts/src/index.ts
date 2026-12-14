// The SDK copies every function's input and output into its traces unless this import says not to,
// whatever the environment says. For this worker that would be people's names, addresses and
// numbers, and whole address books on export and import.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { served } from "./served.ts";
import { directory, service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Reads and changes the people a person keeps in Google Contacts, their groups and their organization's directory, for any Google account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
// Two descriptions: Google Contacts, and the Workspace directory that only Workspace accounts turn
// on (opt-in on connect's page).
runMain(
  Layer.mergeAll(served, service.registered, directory.registered).pipe(
    Layer.provide(worker)
  )
);
