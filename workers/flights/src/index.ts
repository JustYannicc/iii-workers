import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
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
  serve(searchLive).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
