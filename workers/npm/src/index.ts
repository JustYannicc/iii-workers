import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import * as functions from "./functions.ts";
import { service } from "./service.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Publish packages to npm, move their tags and read what is there, as any connected npm account.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.mergeAll(serve(...Object.values(functions)), service.registered).pipe(
    Layer.provide(worker)
  )
);
