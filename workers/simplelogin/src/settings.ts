// What a person can change in iii while the worker runs, with `configuration::set`: how often it
// asks SimpleLogin what changed, and for which account, while something observes an event.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How simplelogin's events watch SimpleLogin.",
  schema: Schema.Struct({
    events_account: Schema.String.annotate({
      title: "Account to watch",
      description:
        "The account whose aliases, contacts and notifications are checked for changes, or empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    poll_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 3600, minimum: 10 })
    )
      .annotate({
        title: "Check interval (seconds)",
        description:
          "How often to check SimpleLogin for new aliases, contacts, alias activity and notifications.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    due_limit: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    event_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 100, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
  }),
});
