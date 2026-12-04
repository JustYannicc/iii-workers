import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { greetLive, welcomeLive } from "./greet.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  description: "Proves a worker can register with the engine and be called.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(greetLive, welcomeLive).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
