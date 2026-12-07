import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { decideLive, listLive, rulesLive } from "./decide.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
// It serves no guard() of its own: it is what the guards ask.
const worker = layer({
  description:
    "Rules a person can read, answering continue, deny or hold before a guarded function runs.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(decideLive, listLive, ...rulesLive).pipe(
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
