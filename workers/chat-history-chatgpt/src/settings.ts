// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Where chat-history-chatgpt finds ChatGPT's data exports.",
  schema: Schema.Struct({
    batchSize: Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 }))
      .annotate({
        description:
          "How many conversations an import adds to your chat history at a time.",
        title: "Conversations per batch",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
    bucket: Schema.NonEmptyString.annotate({
      description:
        "The storage bucket you upload ChatGPT's exports to, which must already exist.",
      title: "Storage bucket",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("chat-history"))),
    deleteAfterImport: Schema.Boolean.annotate({
      description:
        "Delete an export from storage once all of it is imported, with the pictures and files in it, so importing it again means uploading it again.",
      title: "Delete exports after import",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    importOnUpload: Schema.Boolean.annotate({
      description:
        "Import an export as soon as you upload it, which also deletes conversations from your chat history that a complete export no longer has.",
      title: "Import on upload",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    prefix: Schema.String.annotate({
      description:
        "The folder in the storage bucket that holds only ChatGPT's exports, or empty for the whole bucket, since forgetting all chat history deletes every zip and JSON file there.",
      title: "Folder in the bucket",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("chatgpt/"))),
  }),
});

export type SettingsValue = typeof settings.schema.Type;
