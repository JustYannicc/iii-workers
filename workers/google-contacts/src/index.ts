import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { served } from "./served.ts";
import { service } from "./service.ts";

// The SDK copies every function's input and output into its traces, and reads this each time it
// does. For this worker that would be people's names, addresses and numbers, and whole address
// books on export and import.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Reads and changes the people a person keeps in Google Contacts, their groups and their organization's directory, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(Layer.mergeAll(served, service.registered).pipe(Layer.provide(worker)));
