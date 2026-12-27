// Its answers hold the person's tickets, travels and payments, so none of it goes into the
// engine's traces.
import "iii-effect/private";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { functions } from "./functions.ts";
import { site, web } from "./service.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "A person's own SBB account: tickets, travelcards, profile, companions and payment methods.",
  name: manifest.name,
  version: manifest.version,
});

runMain(
  serve(...functions).pipe(
    Layer.provide(
      Layer.mergeAll(settings.layer, site.registered, web.registered)
    ),
    Layer.provide(worker)
  )
);
