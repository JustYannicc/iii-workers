import { Layer } from "effect";
import { layer, runMain } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { SCOPE } from "./record.ts";
import { feed, service } from "./service.ts";
import { settings } from "./settings.ts";
import { luma } from "./site.ts";

// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns guest lists, emails and the person's own events, so it
// keeps payloads out.
process.env.III_DISABLE_TRACE_PAYLOADS ??= "1";

const worker = layer({
  description:
    "Luma events from both sides, as a guest and as a host - events, registrations, tickets, guests, check-in, and changes raised as events - for any Luma account connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings and the watcher's records, and the two descriptions connect
// needs (the calendar's key, the person's feed), registered at start.
runMain(
  Layer.mergeAll(
    functions.pipe(
      Layer.provide([settings.layer, keyValueStore({ scope: SCOPE })])
    ),
    service.registered,
    feed.registered,
    luma.registered
  ).pipe(Layer.provide(worker))
);
