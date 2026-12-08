import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { listItemsLive } from "./functions.ts";
import { service } from "./service.ts";

const worker = layer({
  description:
    "Sample Service's items as functions, for any Sample Service account connected through the connect worker.",
  name: manifest.name,
  version: manifest.version,
});

// The functions, and the description connect needs, registered when the worker starts.
runMain(
  Layer.mergeAll(serve(listItemsLive), service.registered).pipe(
    Layer.provide(worker)
  )
);
