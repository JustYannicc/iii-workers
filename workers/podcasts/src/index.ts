// What a person listens to, and the addresses that are their keys to paid shows, pass through
// this worker's functions, so payloads stay out of the engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import manifest from "../package.json" with { type: "json" };
import { backendLive } from "./backend.ts";
import { copyEpisodeLive, dropCopies } from "./copies.ts";
import { searchLive } from "./directory.ts";
import { episodeEvents, getEpisodeLive, listEpisodesLive } from "./episodes.ts";
import { feedsLive, readDue } from "./feeds.ts";
import { fetcherLive } from "./fetch-feed.ts";
import { importFeedsLive } from "./import-feeds.ts";
import { settings } from "./settings.ts";
import { migrate } from "./tables.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Follows podcast feeds, public and private, keeps their episodes, and says when a new one is out.",
  name: manifest.name,
  version: manifest.version,
});

// The tables are made, if they are not there, before any function is served.
const database = Layer.effectDiscard(migrate).pipe(
  Layer.provideMerge(
    sqlClient({ statementTimeout: "10 seconds", waitAtStart: "1 minute" })
  )
);

const functions = Layer.mergeAll(
  serve(
    searchLive,
    ...feedsLive,
    importFeedsLive,
    listEpisodesLive,
    getEpisodeLive,
    copyEpisodeLive,
    ...backendLive
  ),
  readDue.layer,
  dropCopies.layer,
  episodeEvents.layer
).pipe(Layer.provide(fetcherLive), Layer.provide(database));

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(functions, page).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
