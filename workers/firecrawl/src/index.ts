// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import {
  cancelCrawlLive,
  describeCrawlLive,
  getCrawlLive,
  startCrawlLive,
} from "./crawls.ts";
import { limitsLive } from "./credit-reading.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";
import { extractLive, getCreditsLive, mapLive, searchLive } from "./web.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Searches the web, maps and crawls whole sites, and pulls structured data out of pages, through Firecrawl, for any Firecrawl key connected through connect.",
  name: manifest.name,
  version: manifest.version,
});

// Functions that read a setting wait, at start, until the stored settings are read (up to ten
// seconds); the others serve at once. The description connect needs is registered beside them.
runMain(
  Layer.mergeAll(
    serve(searchLive, mapLive, startCrawlLive, getCrawlLive).pipe(
      Layer.provide(settings.layer)
    ),
    serve(
      extractLive,
      getCreditsLive,
      limitsLive,
      cancelCrawlLive,
      describeCrawlLive
    ),
    service.registered
  ).pipe(Layer.provide(worker))
);
