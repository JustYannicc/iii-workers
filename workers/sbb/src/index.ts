import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { settings } from "./settings.ts";

// Its answers hold the person's tickets, travels and payments, so none of it goes into the
// engine's traces.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "A person's own SBB account: tickets, travelcards, buying a ticket and EasyRide.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(...functions).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
