// The SDK copies every function's input and output into the engine's traces. `put`'s input and
// `get`'s output are secret values, so payloads stay out for the whole process, whatever the
// environment said: this worker is the one place a value must never be copied.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { layer as onePassword, loginsLayer } from "./access.ts";
import { getLive, putLive, removeLive, statusLive } from "./backend.ts";
import { callerCheckLive } from "./caller-check.ts";
import { callersLayer } from "./callers.ts";
import { itemsLive } from "./inventory.ts";
import { keeperLayer } from "./keeper.ts";
import { listKeysLive, releaseKeyLive } from "./keys.ts";
import { findLoginsLive, releaseLoginLive } from "./logins.ts";
import { newsLayer, newsLive, newsSchedule } from "./news.ts";
import { roundTripLive } from "./round-trip.ts";
import { settings } from "./settings.ts";
import { handingLayer } from "./told.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Keeps the values of iii's secrets worker as 1Password items, as its vault backend, and offers the person's website logins to iii's browser.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(
    serve(
      putLive,
      getLive,
      itemsLive,
      removeLive,
      statusLive,
      callerCheckLive,
      roundTripLive,
      listKeysLive,
      releaseKeyLive,
      findLoginsLive,
      releaseLoginLive,
      newsLive
    ),
    newsSchedule
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.layer,
        onePassword(manifest.version),
        loginsLayer(manifest.version),
        callersLayer,
        handingLayer,
        keeperLayer,
        newsLayer
      )
    ),
    Layer.provide(worker)
  )
);
