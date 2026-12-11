// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How google-calendar::agenda and google-calendar::free-busy read Google Calendar: how far ahead they look, how many events one calendar may give, and how many requests run at once; and which calendar google-calendar::on-event-changed watches, how often.",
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
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 10 })
      ).annotate({
        description:
          "Seconds between two questions to Google Calendar while something observes google-calendar::on-event-changed.",
      }),
      60
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        description:
          "How many calendar changes may wait to be sent before a look is held (the token stays, due_full on the poll's wide event) until they go out.",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "Looks a calendar change may stay due (its call timed out, or it was sent and its record not saved) before it is passed over, said as gave_up on the poll's wide event. A call the engine refused does not count.",
        }
      ),
      5
    ),
    watchAccount: withDefault(
      Schema.String.annotate({
        description:
          "The connected Google account whose calendar google-calendar::on-event-changed watches; empty for the default account.",
      }),
      ""
    ),
    watchCalendars: withDefault(
      Schema.Array(
        Schema.Struct({
          calendar: Schema.String.check(Schema.isMinLength(1)).annotate({
            description:
              "The calendar's id, from google-calendar::calendars::list; primary is the account's own.",
          }),
          label: Schema.String.check(Schema.isMinLength(1)).annotate({
            description:
              "The person's own name for it, which the event carries instead of the calendar's id.",
          }),
        })
      ).annotate({
        description:
          "The calendars google-calendar::on-event-changed watches, each with its own record and lock; a change here takes effect at the next look.",
      }),
      [{ calendar: "primary", label: "primary" }]
    ),
  }),
});
