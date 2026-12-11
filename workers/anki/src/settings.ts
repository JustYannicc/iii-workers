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
        "How often what is due is compared with the last check, to raise anki::on-due and anki::on-deck-finished. 0: never.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    maxFileMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        description:
          "The largest media file, import or export handed over in one call, in megabytes. Every answer travels through the engine as one message.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    serve: Schema.Boolean.annotate({
      description:
        "Run Anki's own sync server for the sync account, at the address the account names, for Anki on a phone and a computer to sync with. It speaks plain HTTP: that address must be a private one.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    syncAfterWrites: Schema.Boolean.annotate({
      description:
        "Sync within a minute after a write, so a card an agent added reaches the other devices at their next sync.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    syncEveryMinutes: Minutes.annotate({
      description:
        "How often the collection syncs on its own, so changes made on other devices reach it. 0: only when anki::sync is called or after a write.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});

export type Settings = typeof settings.schema.Type;
