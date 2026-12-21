import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { accountStatusLive } from "./functions.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Read the saved connection status of an npm account through Connect.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(accountStatusLive), service.registered).pipe(
    Layer.provide(worker)
  )
);
