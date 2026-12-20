// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema. Which buckets files go to and
// come from is the hub's environment (environment.ts), not a setting.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the messages hub waits for its backends, how large and how long-lived the files it moves are, the pace of writes to people, and how it fills its store of message history.",
  schema: Schema.Struct({
    attachmentHours: Schema.Int.check(
      Schema.isBetween({ maximum: 8760, minimum: 1 })
    )
      .annotate({
        description:
          "How many hours a file messages::attachments::get put into storage stays there; the hourly sweep deletes it after that.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24))),
    mostFileMegabytes: Schema.Int.check(
      Schema.isBetween({ maximum: 10, minimum: 1 })
    )
      .annotate({
        description:
          "The largest file, in MiB, the hub moves between storage and a backend, either way. Storage takes at most 10 MiB through the engine.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
    backendSeconds: Schema.Int.check(
      Schema.isBetween({ maximum: 300, minimum: 1 })
    )
      .annotate({
        description:
          "How long the hub waits for a backend's answer before saying it is unavailable. A send that times out may still have gone out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    backfillDays: Schema.Int.check(
      Schema.isBetween({ maximum: 36_500, minimum: 1 })
    )
      .annotate({
        description:
          "How far back, in days, the history of each chat is copied into the store. Older messages are still read from the network when someone pages back that far.",
        title: "History kept (days)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(90))),
    backfillPages: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 0 })
    )
      .annotate({
        description:
          "How many pages of history one run of the background copy reads, across all chats; 0 turns the copy off.",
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
          "How many chats may wait for their history to be read again because messages arrived while the history was unavailable. Past it, a new message in another chat is handed over again later.",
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
          "How long to wait before trying the history's database again after it first fails; each later try waits longer, up to the longest wait.",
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
          "The most messages, edits, reactions and other writes to people per account in an hour, whoever calls.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    sendsPerMinute: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "The most writes to people per account in a minute, whoever calls: a person's pace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
  }),
});

/** The settings as the worker reads them. */
export type Settings = typeof settings.schema.Type;
