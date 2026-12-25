// A person's conversations pass through this worker on their way to the index: the SDK must not
// copy any function's input or output into the engine's traces. Set, not
// defaulted: an environment that says otherwise does not turn capture back on.
import "iii-effect/private";
import { Effect, Layer, Schedule, Stream } from "effect";
import { layer, observe, runMain, serve, failureName } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { onExportUploaded } from "./contracts.ts";
import {
  describeLive,
  forgetExportsLive,
  importLive,
  onExportUploadedLive,
} from "./importer.ts";
import { settings } from "./settings.ts";

const worker = layer({
  connections: manifest.connections,
  description:
    "Brings your ChatGPT conversations into chat-history from ChatGPT's data export.",
  name: manifest.name,
  version: manifest.version,
});

/** Observes uploads to one bucket until interrupted (when the bucket setting changes). */
const follow = (bucket: string) =>
  Effect.scoped(
    Effect.gen(function* observing() {
      yield* observe(
        { args: { bucket }, function_id: "storage::on-object-created" },
        onExportUploaded,
        { id: `chat-history-chatgpt-uploads-${bucket}` }
      );
      return yield* Effect.never;
    })
  ).pipe(
    // The storage worker refuses the observer while it is not up, or before the bucket exists:
    // say so, and try again.
    Effect.tapError((failure) =>
      Effect.logWarning(
        `uploads to ${bucket} are not heard yet: ${failureName(failure)}`
      )
    ),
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
const uploads = Layer.effectDiscard(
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

runMain(
  Layer.mergeAll(
    serve(describeLive, importLive, forgetExportsLive, onExportUploadedLive),
    uploads
  ).pipe(Layer.provide(settings.layer), Layer.provide(worker))
);
