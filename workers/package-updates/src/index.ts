// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { onChangedLive, watching } from "./events.ts";
import { historyLive } from "./history.ts";
import { settings } from "./settings.ts";
import { statusLive } from "./status.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Explains pending registry and engine updates from a deployment's update report.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(
    serve(statusLive),
    serve(historyLive),
    // After its observers are in place: whoever waited for this worker to start is then told.
    serve(onChangedLive).pipe(Layer.provide(watching)),
    page
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
