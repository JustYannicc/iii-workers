// How the worker tells observers of media::on-job, through the engine: nobody observing is fine,
// and a failed raise is logged, never the job's failure. A job announces from its own fiber after
// the invocation that started it has answered, so there is no wide event to put a failed raise
// on: the warning carries the event and the engine's code as annotations instead.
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
          Effect.catchTag("CallFailed", ({ code, message }) =>
            Effect.logWarning(
              `${onJob.id} was not raised (${code}): ${message}`
            ).pipe(Effect.annotateLogs({ code, event: onJob.id }))
          ),
          Effect.provideContext(context)
        ),
    };
  })
);
