import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { priceWatching } from "./price-watch.ts";
import { searchLive } from "./search.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Finds flights on Kiwi.com, watches fares and builds a Google Flights link.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.merge(serve(searchLive), priceWatching().layer).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
