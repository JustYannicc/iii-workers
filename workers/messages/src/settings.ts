// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema. Which buckets files go to and
// come from is the hub's environment (environment.ts), not a setting.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the messages hub waits for its backends, how large and how long-lived the files it moves are, and the pace of writes to people.",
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
    sendsPerHour: Schema.Int.check(
      Schema.isBetween({ maximum: 600, minimum: 1 })
    )
      .annotate({
        description:
          "The most messages, edits, reactions and other writes to people per network in an hour, whoever calls.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    sendsPerMinute: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "The most writes to people per network in a minute, whoever calls: a person's pace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
  }),
});
