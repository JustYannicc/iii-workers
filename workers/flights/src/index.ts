import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { ReadText, kiwiToolsLive, toolsJob } from "./kiwi-tools.ts";
import { searchLive } from "./search.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Finds flight offers on Kiwi.com and builds a Google Flights link for the same trip.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(searchLive, kiwiToolsLive), toolsJob.layer).pipe(
    Layer.provide(ReadText.environment),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
