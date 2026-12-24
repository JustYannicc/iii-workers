// What a person can change in iii while the worker runs, with `configuration::set`. Every field
// needs a default and a description. Where the collection is, the Python that runs Anki's
// library, the sync account and the backup bucket are the machine's, in the worker's environment
// (machine.ts).
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Minutes = Schema.Int.check(
  Schema.isBetween({ maximum: 1440, minimum: 0 })
);

export const settings = defineSettings({
  description:
    "Whether the worker runs the Anki sync server, and how often it syncs and checks what is due.",
  schema: Schema.Struct({
    checkEveryMinutes: Minutes.annotate({
      description:
        "How often to check which decks have cards due or are finished, with 0 checking only after a sync you ask for or a card answered here.",
      title: "Due card check interval (minutes)",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    maxFileMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        description:
          "Refuse media files, imports and exports larger than this.",
        title: "Largest file (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    serve: Schema.Boolean.annotate({
      description:
        "Run a sync server for Anki on your phone and computer, which must stay on a private address because it is not encrypted.",
      title: "Anki sync server",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    syncAfterWrites: Schema.Boolean.annotate({
      description:
        "Sync within a minute of a change made here, so it reaches your other devices the next time they sync.",
      title: "Sync after changes",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    syncEveryMinutes: Minutes.annotate({
      description:
        "How often to sync with your Anki sync server, with 0 stopping the scheduled syncs.",
      title: "Sync interval (minutes)",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});

export type Settings = typeof settings.schema.Type;
