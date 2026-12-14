// Keeps a person's cards out of the engine's traces before anything is served.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, observe, runMain, serve } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { activityLive } from "./activity.ts";
import { bridgeLive } from "./bridge.ts";
import { tick } from "./contract/sync.ts";
import { functions } from "./functions.ts";
import { syncServerLive } from "./server.ts";
import { settings } from "./settings.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local
// default. It runs where its collection's folder is, and needs a Python with Anki's own library
// (the python setting; by default uv fetches it).
const worker = layer({
  connections: manifest.connections,
  description:
    "Anki flashcards kept by the engine, with decks, notes, cards, reviews, media, stats and sync with your own Anki sync server.",
  name: manifest.name,
  version: manifest.version,
});

// Every minute: the sync server kept running, a sync when one is due, the due events. A fire that
// finds the last round running is skipped by the tick itself, so the engine queues nothing.
const schedule = Layer.effectDiscard(
  observe(
    { args: { expression: "0 * * * * *" }, function_id: "cron::on-tick" },
    tick
  ).pipe(Effect.asVoid)
);

runMain(
  Layer.mergeAll(serve(...functions), schedule).pipe(
    Layer.provide([bridgeLive, syncServerLive]),
    Layer.provideMerge(activityLive),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
