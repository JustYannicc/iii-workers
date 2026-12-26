// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { consolePage, layer, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { chatCountsLayer } from "./automations/chat-counts.ts";
import { automationFunctions } from "./automations/functions.ts";
import { providing } from "./automations/provider.ts";
import { storeLayer } from "./automations/store.ts";
import { triggering, triggersLayer } from "./automations/triggers.ts";
import { changedLive, makeChanges } from "./changes.ts";
import { mapLive } from "./read-map.ts";
import { getLive, listLive } from "./read.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  connections: manifest.connections,
  description:
    "Shows every app on the engine in one place, with what each does, what starts it and a diagram, and runs the automations a person describes to an agent.",
  name: manifest.name,
  version: manifest.version,
});

// Its page in iii's console: ui/build.mjs writes ui/dist, which pnpm pack-worker ships beside the code.
const page = consolePage(new URL("../ui/dist/", import.meta.url), {
  modules: ["page-body.js"],
});

const functions = Layer.unwrap(
  makeChanges.pipe(
    Effect.map(({ engineChangedLive, following }) =>
      following.pipe(
        Layer.provideMerge(
          serve(listLive, getLive, mapLive, changedLive, engineChangedLive)
        )
      )
    )
  )
);

const automations = Layer.mergeAll(automationFunctions, providing, triggering);

runMain(
  Layer.mergeAll(functions, page, automations).pipe(
    Layer.provide(triggersLayer),
    Layer.provide(storeLayer),
    Layer.provide(chatCountsLayer),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
