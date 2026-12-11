// What a person can change in iii while the worker runs, with `configuration::set`: how often it
// asks SimpleLogin what changed, and for which account, while something observes an event.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How simplelogin's events watch SimpleLogin.",
  schema: Schema.Struct({
    events_account: Schema.String.annotate({
      description:
        "The connected account whose changes simplelogin's events report; empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 10 })
    )
      .annotate({
        description:
          "Seconds between two questions to SimpleLogin for each event something observes.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  }),
});
