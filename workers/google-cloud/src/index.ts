import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { keeping, tick } from "./apis-when.ts";
import { Looks } from "./apis.ts";
import { functions } from "./functions.ts";
import { creation, enabling, projects, services } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Finds and creates Google Cloud projects, keeps the APIs our Google services need switched on and guides Google Sign-In setup through Connect.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    // Observes and looks only once its functions are served.
    Layer.mergeAll(keeping, tick.layer).pipe(
      Layer.provideMerge(functions),
      Layer.provide(Looks.layer),
      Layer.provide(settings.layer)
    ),
    projects.registered,
    creation.registered,
    services.registered,
    enabling.registered
  ).pipe(Layer.provide(worker))
);
