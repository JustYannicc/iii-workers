import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { job, statusLive } from "./check.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Warns the person when a volume is running out of space and reports which folders grew.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  Layer.merge(serve(statusLive), job.layer).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
