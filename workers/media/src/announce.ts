// How the worker tells observers of media::on-job, through the engine: nobody observing is fine,
// and a failed raise is logged, never the job's failure.
import { Effect, Layer } from "effect";
import { raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { onJob } from "./contracts.ts";
import { Announce } from "./jobs.ts";

/** Raises media::on-job. Nobody observing is fine; a failed raise is logged, never the job's. */
export const announceLive = Layer.effect(
  Announce,
  Effect.gen(function* announceService() {
    const context = yield* Effect.context<IIIWorker>();
    return {
      send: (event) =>
        raise(onJob, event).pipe(
          Effect.asVoid,
          Effect.catchTag("CallFailed", ({ message }) =>
            Effect.logWarning(`media::on-job was not raised: ${message}`)
          ),
          Effect.provideContext(context)
        ),
    };
  })
);
