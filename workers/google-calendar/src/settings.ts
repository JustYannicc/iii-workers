// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How google-calendar::agenda and google-calendar::free-busy read Google Calendar: how far ahead they look, how many events one calendar may give, and how many requests run at once.",
  schema: Schema.Struct({
    agendaDays: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 366, minimum: 1 })).annotate(
        {
          description:
            "How many days google-calendar::agenda and google-calendar::free-busy look ahead when the caller gives no end.",
        }
      ),
      7
    ),
    concurrency: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 1 })).annotate({
        description:
          "How many Google accounts are asked at once, and how many calendars of one account.",
      }),
      4
    ),
    mostEvents: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2500, minimum: 1 })
      ).annotate({
        description:
          "The most events google-calendar::agenda reads from one calendar; it says truncated when a calendar had more.",
      }),
      250
    ),
  }),
});
