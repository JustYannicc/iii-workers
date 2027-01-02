// The SDK copies every function's input and output into the engine's traces. `launch`'s output
// carries the licence key, so payloads stay out for the whole process, whatever the environment
// said.
import "iii-effect/private";
import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { layer, runMain, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { recentLayer } from "./asked.ts";
import { browserLayer } from "./callers.ts";
import { layer as cloakhq } from "./cloakhq.ts";
import { lastPlatformLayer } from "./key.ts";
import { launchLive } from "./launch.ts";
import { look, versionLive } from "./offered.ts";
import { machineSeedLayer } from "./seed.ts";
import { cloakbrowser } from "./service.ts";
import { settings } from "./settings.ts";
import { started } from "./starts.ts";
import { statusLive } from "./status.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Supplies CloakBrowser, CloakHQ's patched Chromium, to iii's browser worker as its Chromium provider.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    Layer.mergeAll(
      serve(launchLive, statusLive, versionLive),
      look.layer,
      started.layer
    ).pipe(
      Layer.provide(
        Layer.mergeAll(
          settings.layer,
          cloakhq.pipe(Layer.provide(FetchHttpClient.layer)),
          keyValueStore({ scope: "cloakbrowser" }),
          lastPlatformLayer,
          browserLayer,
          machineSeedLayer,
          recentLayer
        )
      )
    ),
    cloakbrowser.registered
  ).pipe(Layer.provide(worker))
);
