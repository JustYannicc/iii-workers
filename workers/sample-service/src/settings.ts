// What a person can change in iii while the worker runs, with `configuration::set`. Every field
// needs a default and a description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How sample-service::on-item-changed watches Sample Service.",
  schema: Schema.Struct({
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 10 })
    )
      .annotate({
        description:
          "Seconds between two questions to Sample Service while something observes sample-service::on-item-changed.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    due_limit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        description:
          "How many changes may wait to be sent before a look is held (the cursor stays, due_full on the poll's wide event) until they go out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    event_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        description:
          "Looks a change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over, said as gave_up on the poll's wide event. A call the engine refused does not count.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
  }),
});
