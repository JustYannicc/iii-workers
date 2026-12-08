import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { served } from "./served.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Reads and changes the people a person keeps in Google Contacts, their groups and their organization's directory, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(Layer.mergeAll(served, service.registered).pipe(Layer.provide(worker)));
