// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the watching layer asks services and keeps the watch history.",
  schema: Schema.Struct({
    finished_fraction: Schema.Finite.check(
      Schema.isBetween({ maximum: 1, minimum: 0.5 })
    )
      .annotate({
        title: "Share that counts as finished (fraction)",
        description:
          "How much of an item must be played for it to count as finished when its service does not say, such as 0.9 for nine tenths.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.9))),
    merge_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 0 })
    )
      .annotate({
        title: "Same play within (minutes)",
        description:
          "How long after a play another report of the same item can still count as that play, on top of the item's length.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    my_viewers: Schema.Array(Schema.NonEmptyString)
      .annotate({
        title: "Your names as a viewer",
        description:
          "The viewer names your own plays carry in the watch history, for services that several people watch through.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
    service_timeout_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 25, minimum: 1 })
    )
      .annotate({
        title: "Service timeout (seconds)",
        description:
          "How long to wait for each service before giving up on a request.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  }),
});
