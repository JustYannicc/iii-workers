// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How google-photos reads from Google.",
  schema: Schema.Struct({
    batchConcurrency: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "How many items are read from Google at once, by google-photos::library-items::batch-get and by the look at an album's photos before a change to it. Each item is one request against the project's Library quota.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    exportBucket: Schema.NonEmptyString.annotate({
      title: "Bucket for downloaded photos and Takeout files",
      description:
        "Store downloaded photos and videos under media/ and files copied from Takeout archives under takeout/<archive id>/ in this bucket.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("photos"))),
    exportEntryMaxMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 4096, minimum: 1 })
    )
      .annotate({
        title: "Largest Takeout file copied (MB)",
        description:
          "The largest file of a Takeout archive one google-photos::exports::read call copies into storage, in MB. Each 4 MB is one ranged read through google-drive, one after another within the call, so a caller should wait at least a second for each 4 MB.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(64))),
  }),
});
