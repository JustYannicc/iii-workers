// What a person can change in iii while the worker runs. Every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How the Gmail worker reads: how much of a message's text and of an attachment it returns, and how many messages a search finds in each account when the caller does not say; and which mailboxes report new and changed mail, how often.",
  schema: Schema.Struct({
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 10 })
      ).annotate({
        title: "Check for new mail every (seconds)",
        description:
          "How often each mailbox is checked while something is listening for new or changed mail.",
      }),
      30
    ),
    eventAccounts: withDefault(
      Schema.Array(Schema.String.check(Schema.isMinLength(1))).annotate({
        title: "Mailboxes to report",
        description:
          "Report new and changed mail only from these accounts, by the names they have on the Connections page. Empty reports every connected Gmail account.",
      }),
      []
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        title: "Waiting mail events",
        description:
          "Pause a mailbox's checks when this many of its events are waiting for delivery.",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a mail event after this many attempts with an uncertain result.",
        }
      ),
      5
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
          "How much text of each message or text attachment an answer holds before the rest is cut off.",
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
