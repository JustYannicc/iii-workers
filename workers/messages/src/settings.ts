// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema. Which buckets files go to and
// come from is the hub's environment (environment.ts), not a setting.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/** One network's switch. */
const mayRead = (title: string, whose: string, usual: boolean) =>
  Schema.Boolean.annotate({
    description: `Whether agents may read ${whose} chats, messages, people and files. Off, only you can, in the console.`,
    title,
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(usual)));

export const settings = defineSettings({
  description:
    "Which networks agents may read, how the messages hub waits for its backends, how large and how long-lived the files it moves are, the pace of writes to people, and how it fills its store of message history.",
  schema: Schema.Struct({
    agentsMayRead: Schema.Struct({
      otherNetworks: mayRead(
        "Every other network",
        "any other network's",
        false
      ),
      signal: mayRead("Signal", "Signal", true),
      telegram: mayRead("Telegram", "Telegram", false),
      whatsapp: mayRead("WhatsApp", "WhatsApp", true),
      x: mayRead("X (Twitter)", "X", true),
    })
      .annotate({
        description:
          "Which networks agents may read through Messages. A network that is off is also closed to other workers and the command line, since an agent can come through them. Its messages are still stored, and sending still asks you.",
        title: "Networks agents may read",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    attachmentHours: Schema.Int.check(
      Schema.isBetween({ maximum: 8760, minimum: 1 })
    )
      .annotate({
        description:
          "How long a file someone sent you stays in storage before it is deleted.",
        title: "Received files kept for (hours)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    mostFileMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 10, minimum: 1 })
    )
      .annotate({
        description:
          "Refuse files larger than this, whether you send or receive them.",
        title: "Largest file (MiB)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    backendSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 300, minimum: 1 })
    )
      .annotate({
        description:
          "How long to wait for a messaging network before giving up, though a message may still have been sent.",
        title: "Network timeout (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    backfillDays: Schema.Int.check(
      Schema.isBetween({ maximum: 36_500, minimum: 1 })
    )
      .annotate({
        description:
          "How far back each chat's history is copied, with older messages read from the network only when you ask for them.",
        title: "History copied (days)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(90))),
    backfillPages: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 0 })
    )
      .annotate({
        description:
          "How many pages of history one run of the background copy reads across all chats, with 0 stopping the copy.",
        title: "History pages per run",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    historyGapDeletions: Schema.Int.check(
      Schema.isBetween({ maximum: 10_000, minimum: 1 })
    )
      .annotate({
        description:
          "How many deleted messages are remembered for one chat while the history is unavailable, so they are removed once it is back.",
        title: "Deletions remembered per gap",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100))),
    historyGaps: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        description:
          "How many chats can receive messages while the history is unavailable before new messages in other chats are held back and delivered later.",
        title: "Chats waiting while history is down",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    historyRetryMostSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 1 })
    )
      .annotate({
        description:
          "The longest wait between tries to reach the history's database while it is unavailable.",
        title: "Longest wait for the history (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(300))),
    historyRetrySeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 1 })
    )
      .annotate({
        description:
          "How long to wait before trying the history's database again after it first fails, with each later try waiting longer up to the longest wait.",
        title: "First wait for the history (seconds)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    historyPage: Schema.Int.check(
      Schema.isBetween({ maximum: 200, minimum: 1 })
    )
      .annotate({
        description:
          "How many messages one page of a chat's history holds when it is read from the store.",
        title: "Messages per history page",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(50))),
    sendsPerHour: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 1 })
    )
      .annotate({
        description:
          "How many messages, edits, reactions and other visible actions one account can make in an hour before more are refused.",
        title: "Sends per hour",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    sendsPerMinute: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "How many messages, edits, reactions and other visible actions one account can make in a minute before more are refused.",
        title: "Sends per minute",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
  }),
});

/** The settings as the worker reads them. */
export type Settings = typeof settings.schema.Type;
