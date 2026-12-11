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
        description:
          "How much of an item a play must reach to count as finished when its service does not say, 0.9 for nine tenths.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.9))),
    merge_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 0 })
    )
      .annotate({
        description:
          "A play of the same item reported without the same key within this many minutes of the last one (plus the item's length) is the same play.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    service_timeout_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 25, minimum: 1 })
    )
      .annotate({
        description:
          "How long the layer waits for a service, asking its version included: a quarter for the version, the rest for the call (or each page of an import). A slower service is a timed_out problem, or a ServiceFailed timed_out for a call to one. At most 25, below the 30 seconds a caller waits.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  }),
});
