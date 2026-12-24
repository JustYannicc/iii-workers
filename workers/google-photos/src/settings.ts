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
        title: "Photos read at once",
        description:
          "How many photos and videos are read from Google at the same time when a call asks for several.",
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
        title: "Largest Takeout file copied (MiB)",
        description:
          "Refuse to copy files larger than this from a Takeout archive into storage.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(64))),
  }),
});
