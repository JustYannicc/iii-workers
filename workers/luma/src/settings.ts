// What a person can change in iii while the worker runs: how often changes are looked for, and how
// much is looked at.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How often luma looks for changes to raise as luma::on-change and how many hosted events it looks at.",
  schema: Schema.Struct({
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 0 })
      ).annotate({
        description:
          "Minutes between two looks for changes; 0 stops looking (luma::watch::check still runs when called). Luma allows 200 API requests a minute per calendar.",
      }),
      10
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many times a look raises a luma::on-change whose raise may have landed (it timed out) before it gives up on it and says gave_up; a raise the engine refused is raised again without bound.",
        }
      ),
      5
    ),
    hostAccounts: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "Which connected Luma calendars (connect account names) to watch for guests and changes to their events. Empty: the default account, when one is connected.",
      }),
      []
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 120, minimum: 1 })).annotate(
        {
          description:
            "How long a quote from luma::prepare holds before the action must be prepared again.",
        }
      ),
      15
    ),
    mostHostedEvents: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 0 })).annotate({
        description:
          "How many events of each hosted calendar, running or to come, a look reads the guests of, soonest first.",
      }),
      20
    ),
  }),
});
