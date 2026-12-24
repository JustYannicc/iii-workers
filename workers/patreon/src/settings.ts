// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "What the patreon worker asks Patreon for, what counts as a subscription, and how it follows memberships.",
  schema: Schema.Struct({
    account: Schema.String.annotate({
      title: "Account to watch",
      description:
        "The account whose memberships are checked for changes, or empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    lapse_days: Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 0 }))
      .annotate({
        title: "Notice before a membership lapses (days)",
        description:
          "How many days before a cancelled or declined membership ends it is reported as lapsing, with 0 reporting none.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
    raise_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    max_due: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    raises_per_look: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        title: "Changes sent per check",
        description:
          "How many waiting changes one check sends, leaving the rest for the next one.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    poll_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 0 })
    )
      .annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check Patreon for membership changes, with 0 stopping the checks.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    former_are_subscriptions: Schema.Boolean.annotate({
      title: "Include ended memberships",
      description:
        "Count memberships you have ended among your subscriptions, while the list of Patreon memberships always shows them.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    tiers: Schema.Boolean.annotate({
      title: "Ask for membership tiers",
      description:
        "Ask Patreon for the tier of each membership, without which no tier is shown and tier changes are not reported.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    tiers_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 15, minimum: 1 })
    )
      .annotate({
        title: "Tier request timeout (seconds)",
        description:
          "How long to wait for Patreon to answer with tiers before asking again without them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(8))),
  }),
});
