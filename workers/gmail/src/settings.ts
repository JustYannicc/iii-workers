// What a person can change in iii while the worker runs. Every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How the Gmail worker reads: how much of a message's text and of an attachment it returns, and how many messages a search finds in each account when the caller does not say.",
  schema: Schema.Struct({
    maxAttachmentMegabytes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 25, minimum: 0 })
      ).annotate({
        description:
          "The largest attachment whose bytes gmail::attachments::get returns, in megabytes; a larger one answers its size only. Each answer crosses the engine as base64, a third larger.",
      }),
      10
    ),
    maxMessageMegabytes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 25, minimum: 1 })
      ).annotate({
        description:
          "The largest message a draft, import or insert may be, in megabytes; Gmail takes up to 25. A message crosses the engine and connect as base64, a third larger, within connect's 30-second call: raise it only where the uplink to Google is fast.",
      }),
      10
    ),
    maxBodyChars: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1_000_000, minimum: 500 })
      ).annotate({
        description:
          "Characters of a message's text that reading a message or a thread returns, per message; the rest is cut and the message says truncated.",
      }),
      20_000
    ),
    searchLimit: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "Messages a search returns from each account when the caller gives no limit.",
        }
      ),
      20
    ),
  }),
});

export type GmailSettings = typeof settings.schema.Type;
