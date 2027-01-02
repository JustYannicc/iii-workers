// The SDK copies every function's input and output into the engine's traces, which anyone who
// can read traces sees. This worker returns guest lists, emails and the person's own events, so it
// keeps payloads out.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, runMain } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import manifest from "../package.json" with { type: "json" };
import { forgetting } from "./event-watch.ts";
import { functions } from "./functions.ts";
import { SCOPE } from "./record.ts";
import { feed, service, web } from "./service.ts";
import { settings } from "./settings.ts";
import { ignoredOrigin, luma } from "./site.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Luma events from both sides, as a guest and as a host - events, registrations, tickets, guests, check-in, and changes raised as events - for any Luma account connected through Connect.",
  name: manifest.name,
  version: manifest.version,
});

// The functions on their settings and the watcher's records, and the three descriptions connect
// needs (the calendar's key, the person's feed, the signed-in site), registered at start.
runMain(
  Layer.mergeAll(
    functions.pipe(
      Layer.provide([settings.layer, keyValueStore({ scope: SCOPE })])
    ),
    forgetting,
    service.registered,
    feed.registered,
    web.registered,
    luma.registered,
    Layer.effectDiscard(
      ignoredOrigin === undefined
        ? Effect.void
        : Effect.logWarning(
            `LUMA_SITE_ORIGIN ${ignoredOrigin} is not a loopback origin (http://127.0.0.1:<port> or http://localhost:<port>), so it is ignored: the site stays https://luma.com`
          )
    )
  ).pipe(Layer.provide(worker))
);
