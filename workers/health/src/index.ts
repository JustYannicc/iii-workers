// Keeps every function's input and output out of the engine's traces, before anything is served.
import "./private.ts";
import { Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import manifest from "../package.json" with { type: "json" };
import { changedLive } from "./events.ts";
import { forgetSourceLive, ingestLive, reads } from "./functions.ts";
import { settings } from "./settings.ts";
import { listSleepLive, sleepStatsLive } from "./sleep.ts";
import { DATABASE, migrate } from "./store.ts";
import { syncLive, syncSchedule } from "./sync.ts";

const worker = layer({
  description:
    "Health and body data from every source as one set of primitives, kept in the engine and synced, with samples, daily summaries, sleep, workouts and what changed since.",
  name: manifest.name,
  version: manifest.version,
});

const store = sqlClient({
  connection: DATABASE,
  statementTimeout: "60 seconds",
});

// The tables exist before anything is served.
const ready = Layer.effectDiscard(migrate).pipe(Layer.provide(store));

runMain(
  Layer.mergeAll(
    serve(
      ...reads,
      listSleepLive,
      sleepStatsLive,
      ingestLive,
      forgetSourceLive,
      syncLive,
      changedLive
    ),
    syncSchedule.layer
  ).pipe(
    Layer.provide(ready),
    Layer.provide(store),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
