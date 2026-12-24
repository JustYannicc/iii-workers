// What a person can change in iii while the worker runs: how much one health pull asks of
// Withings, which allows 120 requests a minute for the whole app, shared by every account.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const between = (
  minimum: number,
  maximum: number,
  words: { readonly description: string; readonly title: string }
) => Schema.Int.check(Schema.isBetween({ maximum, minimum })).annotate(words);

export const settings = defineSettings({
  description:
    "How much one withings::health::pull asks of Withings: requests, nights of sleep stages, recent days read again, and how far back the first pull goes.",
  schema: Schema.Struct({
    backfillFrom: withDefault(
      Schema.String.check(
        Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2})?$/u)
      ).annotate({
        description:
          "The earliest day to go back to when an account's history is first read, as YYYY-MM-DD, or empty for the whole history.",
        title: "History start date",
      }),
      ""
    ),
    nightsPerPull: withDefault(
      between(1, 50, {
        description:
          "How many new or changed nights one batch adds with their sleep stages, leaving the rest for the next one.",
        title: "Nights per batch",
      }),
      7
    ),
    recentDays: withDefault(
      between(0, 30, {
        description:
          "How many recent days to read again in full, so what was deleted in Withings is deleted here too, with 0 stopping that.",
        title: "Recent days read again",
      }),
      3
    ),
    requestsPerPull: withDefault(
      between(4, 200, {
        description:
          "How many requests one batch of data may send to Withings, with more of them loading a long history sooner.",
        title: "Requests per batch",
      }),
      20
    ),
  }),
});
