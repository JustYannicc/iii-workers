// The worker as it runs: the functions it is given, the watch, its site registered with
// web-sessions and its service with Connect, every request at a person's pace. src/index.ts runs
// it with what the worker serves; the proof on an engine (live/worker.ts) with the writes as they
// will be served once confirmed.
import { Duration, Effect, Layer } from "effect";
import { layer, runMain } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { watchJob } from "./contracts.ts";
import type { functions as served } from "./functions.ts";
import { webService } from "./migros/service.ts";
import { guesses, site } from "./migros/site.ts";
import { webSessions } from "./migros/web-sessions.ts";
import { paced, standIn } from "./route.ts";
import { settings } from "./settings.ts";
import { forgetting, slotWatching } from "./slot-watch.ts";
import { lookerLive } from "./watch.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Migros's online shop as functions, from catalogue and the usual items through cart, slots and checkout behind approval to orders and Cumulus.",
  name: manifest.name,
  version: manifest.version,
});

/**
 * Runs the worker serving `functions`. The real shop is reached through the web-sessions worker,
 * which the worker registers its site with when it starts (at MIGROS_WEB_URL's stand-in website
 * for a proof). MIGROS_STAND_IN instead points it straight at the stand-in shop (stand-in/serve.ts),
 * without web-sessions. Both come from the machine's environment and are never settings, so no one
 * can point a running worker at another shop by changing one.
 */
export const runWorker = (functions: typeof served) => {
  const standInAt = process.env.MIGROS_STAND_IN;
  const route = paced(
    settings.get.pipe(
      Effect.map(({ paceMillis }) => Duration.millis(paceMillis))
    )
  ).pipe(
    Layer.provide(
      standInAt === undefined ? webSessions(guesses) : standIn(standInAt)
    )
  );
  runMain(
    Layer.mergeAll(
      functions,
      slotWatching.layer,
      forgetting,
      watchJob.layer.pipe(Layer.provide(lookerLive)),
      standInAt === undefined
        ? Layer.mergeAll(site.registered, webService.registered)
        : Layer.empty
    ).pipe(
      Layer.provide(route),
      Layer.provide(settings.layer),
      Layer.provide(worker)
    )
  );
};
