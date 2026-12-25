// Trace payloads stay on: a name and a greeting are all its functions take and return, nothing of a
// person's. pnpm new-worker turns this line into `import "iii-effect/private";` in every copy.
import { Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { composeLive } from "./compose.ts";
import { greetedLive, greetLive, shoutLive, welcomeLive } from "./greet.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
// Its views are read from views/ in the folder it is started from (pnpm dev starts it here).
const worker = layer({
  connections: manifest.connections,
  description: "Proves a worker can register with the engine and be called.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

runMain(
  Layer.mergeAll(
    serve(greetLive, welcomeLive, shoutLive, composeLive, greetedLive),
    page
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
