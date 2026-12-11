// What a person can change in iii while the worker runs, with `configuration::set`: how fast the
// worker may talk to the shop, how much a list returns, how long a checkout quote holds, and
// what the watch looks at. The configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How fast migros talks to the shop, how many products a search returns, how long a checkout quote holds, and how often and for whom the watch looks.",
  schema: Schema.Struct({
    paceMillis: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 60_000, minimum: 500 })
      ).annotate({
        description:
          "Least time between two requests to the shop for one account, in milliseconds: never faster than a person clicking.",
      }),
      2000
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })).annotate({
        description:
          "How long a quote from migros::checkout::prepare can be placed, in minutes.",
      }),
      10
    ),
    searchLimit: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })).annotate({
        description:
          "How many products a search or a list returns unless asked.",
      }),
      20
    ),
    watch: withDefault(
      Schema.Boolean.annotate({
        description:
          "Whether migros::watch::check looks for order changes, opened slots and products going out of stock in the cart.",
      }),
      true
    ),
    watchAccounts: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "Which connected accounts the watch looks at, by name; the default account when empty.",
      }),
      []
    ),
    watchMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 15 })
      ).annotate({
        description:
          "Least time between two looks, in minutes; the schedule ticks every 15 and skips until this has passed.",
      }),
      15
    ),
  }),
});
