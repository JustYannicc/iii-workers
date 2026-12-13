// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { egressRouteFromEnvironment } from "./egress.ts";
import { functions } from "./functions.ts";
import { Vanities } from "./profile.ts";
import { settings } from "./settings.ts";
import { registered } from "./site.ts";

const worker = layer({
  description:
    "A person's own LinkedIn profile, read and edited through their own signed-in web session.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and LinkedIn's description for web-sessions, registered when the worker starts
// and again when its pace setting changes. Every run is held to the machine's egress route when
// its environment names one.
runMain(
  Layer.mergeAll(functions, registered).pipe(
    Layer.provide(
      Layer.mergeAll(settings.layer, Vanities.layer, egressRouteFromEnvironment)
    ),
    Layer.provide(worker)
  )
);
