// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { egressRouteFromEnvironment } from "./egress.ts";
import { functions } from "./functions.ts";
import { Vanities } from "./profile.ts";
import { web } from "./service.ts";
import { settings } from "./settings.ts";
import { ignoredOrigin, registered } from "./site.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A person's own LinkedIn profile, read and edited through their own signed-in web session.",
  name: manifest.name,
  version: manifest.version,
});

// The functions; LinkedIn's description for web-sessions, registered when the worker starts and
// again when its pace setting changes; and its service for Connect, where a person adds the
// account. Every run is held to the machine's egress route when its environment names one.
runMain(
  Layer.mergeAll(
    functions,
    registered,
    web.registered,
    Layer.effectDiscard(
      ignoredOrigin === undefined
        ? Effect.void
        : Effect.logWarning(
            `LINKEDIN_SITE_ORIGIN ${ignoredOrigin} is not a loopback origin (http://127.0.0.1:<port> or http://localhost:<port>), so it is ignored: the site stays https://www.linkedin.com`
          )
    )
  ).pipe(
    Layer.provide(
      Layer.mergeAll(settings.layer, Vanities.layer, egressRouteFromEnvironment)
    ),
    Layer.provide(worker)
  )
);
