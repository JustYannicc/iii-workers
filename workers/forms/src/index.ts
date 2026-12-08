import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./forms.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Reads a person's Google Forms and publishes or closes them, for any Google account connected through signalbox-connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(functions, service.registered).pipe(Layer.provide(worker))
);
