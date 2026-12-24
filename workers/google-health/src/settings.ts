// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

export const settings = defineSettings({
  description: "How google-health reads Google Health for the health worker.",
  schema: Schema.Struct({
    backfillFrom: Schema.String.check(
      Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2})?$/u)
    )
      .annotate({
        description:
          "The earliest day to go back to when an account's history is first read, as YYYY-MM-DD, or empty for the whole history.",
        title: "History start date",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    pageSize: between(100, 5000)
      .annotate({
        description:
          "The largest number of readings a batch asks Google for in one request, except that sleep and workouts always come 25 at a time.",
        title: "Readings per request",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    lateDays: between(1, 30)
      .annotate({
        description:
          "How many recent days to read again once a day for data your tracker uploaded late, with anything uploaded later than that missed.",
        title: "Days checked for late uploads",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(7))),
    rereadDays: between(1, 14)
      .annotate({
        description:
          "How many recent days to read again in full, so what was changed or deleted in Google Health is changed or deleted here too.",
        title: "Recent days read again",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
    rereadEveryMinutes: between(0, 1440)
      .annotate({
        description:
          "How often recent days are read again while your history is still loading, with 0 doing it in every batch, which slows the history down.",
        title: "Recent days interval (minutes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    requestsPerPull: between(1, 250)
      .annotate({
        description:
          "How many requests one batch of data may send to Google, with more of them loading a long history sooner.",
        title: "Requests per batch",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  }),
});

export type Settings = typeof settings.schema.Type;
