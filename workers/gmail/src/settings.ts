// What a person can change in iii while the worker runs. Every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How the Gmail worker reads: how much of a message's text and of an attachment it returns, and how many messages a search finds in each account when the caller does not say; how long finished scheduled sends and snoozes stay in its lists; and which mailboxes report new and changed mail, how often.",
  schema: Schema.Struct({
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 10 })
      ).annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check Gmail for new and changed mail while something is listening for it.",
      }),
      30
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose new and changed mail is reported, or empty for every connected Gmail account.",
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
    keepFinishedDays: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 365, minimum: 1 })).annotate(
        {
          title: "Keep finished sends and snoozes (days)",
          description:
            "Scheduled mail that was sent, cancelled, changed or failed, and snoozes that came back or were cancelled, leave the worker's lists after this many days, while mail that did not go out stays until you were told, for about a month if no notice reaches you, and a snooze that failed stays until you cancel it.",
        }
      ),
      30
    ),
    maxAttachmentMegabytes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 25, minimum: 0 })
      ).annotate({
        title: "Largest attachment (MiB)",
        description:
          "The largest attachment an answer includes as a file, while a larger one gives only its size and, for a text file, its text.",
      }),
      10
    ),
    maxMessageMegabytes: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 25, minimum: 1 })
      ).annotate({
        title: "Largest message (MB)",
        description:
          "Refuse drafts and imported messages larger than this, attachments included.",
      }),
      10
    ),
    maxBodyChars: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1_000_000, minimum: 500 })
      ).annotate({
        title: "Text per message (characters)",
        description:
          "How much text of each message or text attachment an answer holds before the rest is cut off, except that you always see the whole text when approving a draft.",
      }),
      20_000
    ),
    searchLimit: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Search results",
          description:
            "How many messages a search returns from each account when a call does not say.",
        }
      ),
      20
    ),
  }),
});

export type GmailSettings = typeof settings.schema.Type;
