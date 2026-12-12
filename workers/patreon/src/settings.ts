// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "What the patreon worker asks Patreon for, what counts as a subscription, and how it follows memberships.",
  schema: Schema.Struct({
    account: Schema.String.annotate({
      description:
        "The connected Patreon account whose memberships are followed for patreon::on-membership; empty for the default account.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    lapse_days: Schema.Int.check(Schema.isBetween({ maximum: 60, minimum: 0 }))
      .annotate({
        description:
          "How many days before a cancelled or declined membership ends patreon::on-membership says it is lapsing; 0 says nothing ahead.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
    raise_attempts: Schema.Int.check(
      Schema.isBetween({ maximum: 50, minimum: 1 })
    )
      .annotate({
        description:
          "How many times the same patreon::on-membership event is raised in a way that may have landed, counted in its record across every copy of the worker and every restart (it timed out, was interrupted, or answered and could not be recorded) before it gives the event up: takes it off the due list for good and reports its id in given_up. A raise the engine refused (function_not_found, FORBIDDEN) is not counted: it stays due.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(5))),
    max_due: Schema.Int.check(
      Schema.isBetween({ maximum: 100_000, minimum: 1 })
    )
      .annotate({
        description:
          "How many patreon::on-membership events may wait to be raised for one account. A look that would take more is held: it records nothing new, raises again what is due, and reports due_full until what is due is taken. Only events still raised wait: one given up has left the list. A look when nothing is due goes ahead. Each raised event is one call of patreon::on-membership, at most raises_per_look per look.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    raises_per_look: Schema.Int.check(
      Schema.isBetween({ maximum: 1000, minimum: 1 })
    )
      .annotate({
        description:
          "How many due patreon::on-membership events one look raises, oldest first; the rest stay due for the next look, and the look reports more_due. Each raise can take up to 30 seconds and takes one write of the record, so this bounds how long one look runs and how often it writes.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(25))),
    poll_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 0 })
    )
      .annotate({
        description:
          "How often the memberships are looked at for patreon::on-membership, in minutes; 0 turns following off. Each look is one request to Patreon, two when the request with tiers is given up.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    former_are_subscriptions: Schema.Boolean.annotate({
      description:
        "Whether watching::subscriptions::list counts memberships the person has ended (former_patron). patreon::memberships::list always has them.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
    tiers: Schema.Boolean.annotate({
      description:
        "Whether to ask Patreon for each membership's tiers. Patreon has timed out on that question for people with hundreds of memberships; when it does, the worker asks again without tiers. Turn it off to skip the first try.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    tiers_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 15, minimum: 1 })
    )
      .annotate({
        description:
          "How long the question with tiers may take before the worker asks again without them. The question without tiers needs the rest of the watching layer's service_timeout_seconds (20 unless set), so keep this well under it.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(8))),
  }),
});
