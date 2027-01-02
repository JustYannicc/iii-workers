import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { Currency } from "./contracts.ts";

export const settings = defineSettings({
  description:
    "Choose how often to check fares, their currency and how Google Flights opens.",
  schema: Schema.Struct({
    checkEveryHours: Schema.Union([
      Schema.Literal(0),
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(12)),
    ])
      .annotate({
        title: "Price check interval (hours)",
        description:
          "How often to check fares for trips you watch, with 0 to stop checks.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(12))),
    currency: Currency.annotate({
      title: "Fare currency",
      description:
        "Choose the three-letter currency code for fares when a call does not say.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("CHF"))),
    language: Schema.String.check(Schema.isPattern(/^[a-z]{2}$/u))
      .annotate({
        title: "Language",
        description: "The language of Google Flights, as a code such as en.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("en"))),
    country: Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/u))
      .annotate({
        title: "Country",
        description:
          "Choose the country for Google Flights prices with a code such as CH.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("CH"))),
  }),
});
