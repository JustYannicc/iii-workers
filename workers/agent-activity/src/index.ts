import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { listLive } from "./list.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "List agent outcomes and outstanding waits in a bounded time window.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(listLive).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
