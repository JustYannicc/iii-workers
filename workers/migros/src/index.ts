import { Duration, Effect, Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { watchJob } from "./contracts.ts";
import { functions } from "./functions.ts";
import { site } from "./migros/site.ts";
import { webSessions } from "./migros/web-sessions.ts";
import { paced, standIn } from "./route.ts";
import { settings } from "./settings.ts";
import { lookerLive } from "./watch.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns a person's orders, addresses and receipts, so it
// keeps payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Migros's online shop as functions, from catalogue and the usual items through cart, slots and checkout behind approval to orders and Cumulus.",
  name: manifest.name,
  version: manifest.version,
});

// The real shop is reached through the web-sessions worker, which this worker registers its site
// with when it starts. MIGROS_STAND_IN points the worker at the stand-in shop instead
// (stand-in/serve.ts), for a proof on an engine; it is never a setting, so no one can point a
// running worker at another shop by changing one.
const standInAt = process.env.MIGROS_STAND_IN;
const route = paced(
  settings.get.pipe(Effect.map(({ paceMillis }) => Duration.millis(paceMillis)))
).pipe(
  Layer.provide(standInAt === undefined ? webSessions : standIn(standInAt))
);

runMain(
  Layer.mergeAll(
    functions,
    watchJob.layer.pipe(Layer.provide(lookerLive)),
    standInAt === undefined ? site.registered : Layer.empty
  ).pipe(
    Layer.provide(route),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
