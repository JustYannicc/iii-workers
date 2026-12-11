import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { getLive, putLive, removeLive, statusLive } from "./backend.ts";
import { callersLayer } from "./callers.ts";
import { layer as onePassword } from "./sdk.ts";
import { settings } from "./settings.ts";

// The SDK copies every function's input and output into the engine's traces. `put`'s input and
// `get`'s output are secret values, so payloads stay out for the whole process, whatever the
// environment said: this worker is the one place a value must never be copied.
process.env.III_DISABLE_TRACE_PAYLOADS = "1";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  description:
    "Keeps the values of iii's secrets worker as 1Password items, as its vault backend.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(putLive, getLive, removeLive, statusLive).pipe(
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
