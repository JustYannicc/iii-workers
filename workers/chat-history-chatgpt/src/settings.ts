// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Where chat-history-chatgpt finds ChatGPT's data exports.",
  schema: Schema.Struct({
    batchSize: Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 }))
      .annotate({
        description:
          "How many conversations one chat-history::ingest::add call carries.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
    bucket: Schema.NonEmptyString.annotate({
      description:
        "The storage worker's bucket the exports are uploaded to. It must be one of the storage worker's buckets.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("chat-history"))),
    deleteAfterImport: Schema.Boolean.annotate({
      description:
        "Delete the export file once every conversation in it could be read. What the index does not keep goes with it: pictures and files, other versions of edited questions and answers, reasoning, and what went to and from tools. Off keeps the file, to import again later.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    importOnUpload: Schema.Boolean.annotate({
      description:
        "Import an export as soon as it is uploaded under the prefix, without anyone calling chat-history::import.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    prefix: Schema.String.annotate({
      description:
        "Where in the bucket ChatGPT's exports go, such as chatgpt/.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("chatgpt/"))),
  }),
});

export type SettingsValue = typeof settings.schema.Type;
