// The history holds what a person watched, so payloads stay out of the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import manifest from "../package.json" with { type: "json" };
import { archiveLive } from "./archive.ts";
import { historyLive } from "./history.ts";
import { laterLive } from "./later.ts";
import { ownListsLive } from "./own-lists.ts";
import { routerLive } from "./router.ts";
import { settings } from "./settings.ts";
import { standingLive } from "./standing.ts";
import { migrate } from "./store.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "One place for everything a person watches across services, with their lists, subscriptions, what is new, progress and a watch history of their own.",
  name: manifest.name,
  version: manifest.version,
});

// The history's table is made, if it is not there, before any function is served.
const history = Layer.effectDiscard(migrate).pipe(
  Layer.provideMerge(
    sqlClient({ statementTimeout: "10 seconds", waitAtStart: "1 minute" })
  )
);

runMain(
  serve(
    ...routerLive,
    ...historyLive,
    ...archiveLive,
    ...laterLive,
    ...ownListsLive,
    ...standingLive
  ).pipe(
    Layer.provide(history),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
