// Hears an export as soon as it is uploaded: the worker observes the storage bucket its settings
// name, and another one when that setting changes.
import { Effect, Layer, Schedule, Stream } from "effect";
import { observe, sayingChanges } from "iii-effect";

import { onExportUploaded } from "./contracts.ts";
import { settings } from "./settings.ts";

/** Observes uploads to one bucket until interrupted (when the bucket setting changes). */
const follow = (bucket: string) =>
  Effect.scoped(
    observe(
      { args: { bucket }, function_id: "storage::on-object-created" },
      onExportUploaded,
      { id: `chat-history-chatgpt-uploads-${bucket}` }
    ).pipe(
      // The storage worker refuses the observer while it is not up, or before the bucket exists:
      // say so once, and try again. Around this alone, since what follows never ends, and only
      // an end says that it works again.
      sayingChanges(`observing uploads to ${bucket}`),
      Effect.andThen(Effect.never)
    )
  ).pipe(
    Effect.retry({
      // 2 seconds, doubling, at most a minute.
      schedule: Schedule.min([
        Schedule.exponential("2 seconds"),
        Schedule.spaced("1 minute"),
      ]),
    }),
    Effect.ignore
  );

/** Hears every upload to the settings' bucket, again whenever the bucket setting changes. */
export const uploads = Layer.effectDiscard(
  Effect.gen(function* watch() {
    const start = yield* settings.get;
    yield* settings.changes.pipe(
      Stream.map((value) => value.bucket),
      Stream.prepend([start.bucket]),
      Stream.changes,
      Stream.switchMap((bucket) => Stream.fromEffect(follow(bucket))),
      Stream.runDrain,
      Effect.forkScoped
    );
  })
);
