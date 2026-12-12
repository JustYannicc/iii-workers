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
          "The earliest day (YYYY-MM-DD) google-health::health::pull reaches back to; empty for as far back as Google Health has data.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    pageSize: between(100, 5000)
      .annotate({
        description:
          "Data points asked for in one request. A pull answers at most 5000 records, so it stops before a page that could pass that; a type's day is declared complete only when all its pages fit in one answer. Sleep and exercise come 25 at a time whatever this says.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1000))),
    lateDays: between(1, 30)
      .annotate({
        description:
          "How many recent days google-health::health::pull reads again once a day, for data a tracker uploads late. Data that reaches Google Health more than this many days after the day it belongs to is not read.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(7))),
    rereadDays: between(1, 14)
      .annotate({
        description:
          "How many recent days each pass of google-health::health::pull reads again in full, one day at a time, so changes and deletions at Google reach the health layer. The pull asks Google for no change notifications. A pass also reaches back to where the last one ended, however long ago.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
    rereadEveryMinutes: between(0, 1440)
      .annotate({
        description:
          "While history is still being read, how often the recent days are read again; once history is done, every pull reads them.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
    requestsPerPull: between(1, 250)
      .annotate({
        description:
          "Most requests to Google one google-health::health::pull or google-health::origins::list sends. Google allows 300 a minute per person by default, 150 for an app it has not verified.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
  }),
});

export type Settings = typeof settings.schema.Type;
