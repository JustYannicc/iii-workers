// What a person can change in iii while the worker runs: how much one health pull asks of
// Withings, which allows 120 requests a minute for the whole app, shared by every account.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const between = (minimum: number, maximum: number, description: string) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum })).annotate({
    description,
  });

export const settings = defineSettings({
  description:
    "How much one withings::health::pull asks of Withings: requests, nights of sleep stages, recent days read again, and how far back the first pull goes.",
  schema: Schema.Struct({
    backfillFrom: withDefault(
      Schema.String.check(
        Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2})?$/u)
      ).annotate({
        description:
          "The first day the first pull reads, YYYY-MM-DD; empty for the account's whole history.",
      }),
      ""
    ),
    nightsPerPull: withDefault(
      between(
        1,
        50,
        "Nights whose sleep stages one pull reads; each takes a request or two."
      ),
      7
    ),
    recentDays: withDefault(
      between(
        0,
        30,
        "Recent days every pull reads again whole, so data deleted in Withings is deleted in the layer too; 0 turns that off."
      ),
      3
    ),
    requestsPerPull: withDefault(
      between(4, 200, "The most requests one pull sends to Withings."),
      20
    ),
  }),
});
