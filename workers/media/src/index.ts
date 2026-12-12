// Keeps every function's input and output out of the engine's traces, whatever the environment says.
import "iii-effect/private";
import { Effect, Layer } from "effect";
import { call, layer, runMain, serve } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { onJob } from "./contracts.ts";
import {
  captionsLive,
  detailsLive,
  downloadLive,
  transcriptLive,
} from "./handlers.ts";
import { hostLive } from "./host.ts";
import { Announce, jobsLive } from "./jobs.ts";
import { storeLive } from "./kept.ts";
import { settings } from "./settings.ts";
import { onJobLive, statusLive } from "./status.ts";
import { storageLive } from "./storage.ts";
import { toolsLive } from "./tools.ts";

// The worker's name is the package name; the engine address comes from III_URL, else the local default.
const worker = layer({
  description:
    "Gets video and audio from a link - its details, the file, its captions and its speech put into words.",
  name: manifest.name,
  version: manifest.version,
});

/** Raises media::on-job. Nobody observing is fine; a failed raise is logged, never the job's. */
const announce = Layer.effect(
  Announce,
  Effect.gen(function* announceService() {
    const context = yield* Effect.context<IIIWorker>();
    return {
      send: (event) =>
        call(onJob, event).pipe(
          Effect.asVoid,
          Effect.catchTag("CallFailed", ({ message }) =>
            Effect.logWarning(`media::on-job was not raised: ${message}`)
          ),
          Effect.provideContext(context)
        ),
    };
  })
);

runMain(
  serve(
    detailsLive,
    captionsLive,
    transcriptLive,
    downloadLive,
    statusLive,
    onJobLive
  ).pipe(
    Layer.provide([jobsLive, storeLive, toolsLive, storageLive]),
    Layer.provide([announce, settings.layer, hostLive]),
    Layer.provide(worker)
  )
);
