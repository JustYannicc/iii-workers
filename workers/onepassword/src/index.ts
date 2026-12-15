// The SDK copies every function's input and output into the engine's traces. `put`'s input and
// `get`'s output are secret values, so payloads stay out for the whole process, whatever the
// environment said: this worker is the one place a value must never be copied.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getLive, putLive, removeLive, statusLive } from "./backend.ts";
import { callerCheckLive } from "./caller-check.ts";
import { callersLayer } from "./callers.ts";
import { itemsLive, removeOrphanLive } from "./inventory.ts";
import { roundTripLive } from "./round-trip.ts";
import { layer as onePassword } from "./sdk.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Keeps the values of iii's secrets worker as 1Password items, as its vault backend.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.merge(
    consolePage(new URL("../ui/dist/", import.meta.url)),
    serve(
      putLive,
      getLive,
      itemsLive,
      removeOrphanLive,
      removeLive,
      statusLive,
      callerCheckLive,
      roundTripLive
    )
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.layer,
        onePassword(manifest.version),
        callersLayer
      )
    ),
    Layer.provide(worker)
  )
);
