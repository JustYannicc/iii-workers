// What a person can change in iii while the worker runs; every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How much text of a file one answer holds, and which accounts report changed files, how often.",
  schema: Schema.Struct({
    maxChars: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2_000_000, minimum: 1000 })
      ).annotate({
        title: "Text per answer (characters)",
        description:
          "How much text of a file one answer holds before the rest is cut off.",
      }),
      100_000
    ),
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 10 })
      ).annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Google Drive for changed files while something is listening for them.",
      }),
      60
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose files are checked for changes, or empty for every connected Google Drive account.",
      }),
      []
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
        }
      ),
      5
    ),
  }),
});
