// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/** A bucket's name, as iii's storage worker takes it. */
const BUCKET = /^[a-z0-9][a-z0-9_-]{0,62}$/u;

export const settings = defineSettings({
  description:
    "How the messages hub waits for its backends, where files go in storage, and the pace of writes to people.",
  schema: Schema.Struct({
    bucket: Schema.String.check(Schema.isPattern(BUCKET))
      .annotate({
        description:
          "The bucket in iii's storage worker that messages::attachments::get puts files into. It must exist there.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("messages"))),
    fileBuckets: Schema.Array(Schema.String.check(Schema.isPattern(BUCKET)))
      .annotate({
        description:
          "The storage buckets a write may send a file from. A file elsewhere is refused, so an agent cannot send whatever storage holds.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(["messages"]))),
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
