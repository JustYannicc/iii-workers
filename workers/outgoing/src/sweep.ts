// Deletes files past their time: when the worker starts, then every hour. It runs in this process
// and not on iii's cron worker, so nothing else has to be there for a file to go.
import { Duration, Effect, Layer, Schedule } from "effect";
import { saidOnce } from "iii-effect";

import { deleteOlderThan } from "./bucket.ts";
import { settings } from "./settings.ts";

export const sweepOnce = Effect.gen(function* sweeping() {
  if (!(yield* settings.loaded)) {
    // The default could be shorter than what a person chose.
    yield* Effect.logWarning(
      "how long files are kept is not known yet, so none are deleted this time"
    );
    return;
  }
  const { keepHours } = yield* settings.get;
  const { deleted, left } = yield* deleteOlderThan(keepHours);
  if (deleted > 0) {
    yield* Effect.logInfo(`deleted ${deleted} files past their time`);
  }
  if (left > 0) {
    yield* Effect.logWarning(`${left} files past their time are still there`);
  }
});

export const sweepLive = Layer.effectDiscard(
  sweepOnce.pipe(
    saidOnce("deleting files past their time"),
    Effect.repeat(Schedule.spaced(Duration.hours(1))),
    Effect.forkScoped
  )
);
