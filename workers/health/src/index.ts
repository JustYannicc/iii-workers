// Keeps every function's input and output out of the engine's traces, before anything is served.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { layer, runMain, serve } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";

import manifest from "../package.json" with { type: "json" };
import { changedLive, sourceChangedLive } from "./events.ts";
import {
  forgetEverythingLive,
  forgetSourceLive,
  ingestLive,
  reads,
} from "./functions.ts";
import { probeTraces } from "./private-traces.ts";
import { settings } from "./settings.ts";
import { listSleepLive, sleepStatsLive } from "./sleep.ts";
import { DATABASE, migrate } from "./store.ts";
import { syncLive, syncSchedule } from "./sync.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Health and body data from every source as one set of primitives, kept in the engine and synced, with samples, daily summaries, sleep, workouts and what changed since.",
  name: manifest.name,
  version: manifest.version,
});

const store = sqlClient({
  connection: DATABASE,
  statementTimeout: "60 seconds",
  waitAtStart: "1 minute",
});

// The tables exist before anything is served.
const ready = Layer.effectDiscard(migrate).pipe(Layer.provide(store));

// Nothing is served while the database worker would copy health's values into the engine's
// traces: the worker stops at start, saying so (private-traces.ts).
const tracesPrivate = Layer.effectDiscard(
  probeTraces().pipe(
    Effect.flatMap((probe) =>
      probe.kind === "unchecked"
        ? Effect.logWarning(
            `could not check that the database worker keeps values out of traces: ${probe.reason}`
          )
        : Effect.void
    )
  )
);

runMain(
  Layer.mergeAll(
    serve(
      ...reads,
      listSleepLive,
      sleepStatsLive,
      ingestLive,
      forgetEverythingLive,
      forgetSourceLive,
      syncLive,
      changedLive,
      sourceChangedLive
    ),
    syncSchedule.layer
  ).pipe(
    Layer.provide(ready),
    Layer.provide(tracesPrivate),
    Layer.provide(store),
    Layer.provide(settings.layer),
    Layer.provide(worker)
  )
);
