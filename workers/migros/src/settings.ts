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
        title: "Minimum gap between requests (milliseconds)",
        description:
          "How long to wait between two requests to Migros for one account.",
      }),
      2000
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })).annotate({
        title: "Quote valid for (minutes)",
        description: "How long a quote can be used before you need a new one.",
      }),
      10
    ),
    searchLimit: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })).annotate({
        title: "Search results",
        description:
          "How many products a search, the offers or your favourites return when a call does not say.",
      }),
      20
    ),
    watch: withDefault(
      Schema.Boolean.annotate({
        title: "Check for changes",
        description:
          "Check Migros for order changes, delivery slots you watch for and products in your cart that can't be bought online any more.",
      }),
      true
    ),
    watchAccounts: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose orders and cart are checked for changes, or empty for the default account, with any account that watches for a slot always included.",
      }),
      []
    ),
    watchMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 15 })
      ).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check Migros for changes, in steps of 15 minutes.",
      }),
      15
    ),
  }),
});
