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
          title: "Days to look ahead",
          description:
            "How many days the agenda and busy times cover when a call gives neither an end nor a number of days.",
        }
      ),
      7
    ),
    concurrency: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 16, minimum: 1 })).annotate({
        title: "Accounts and calendars read at once",
        description:
          "How many Google accounts are read at the same time, and how many calendars of each account.",
      }),
      4
    ),
    mostEvents: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 2500, minimum: 1 })
      ).annotate({
        title: "Events per calendar",
        description:
          "How many events the agenda shows from each calendar before the rest are left out.",
      }),
      250
    ),
    pollSeconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 10 })
      ).annotate({
        title: "Check interval (seconds)",
        description: "How often to check Google Calendar for changed events.",
      }),
      60
    ),
    dueLimit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      }),
      1000
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
        }
      ),
      5
    ),
    watchAccount: withDefault(
      Schema.String.annotate({
        title: "Account to watch",
        description:
          "The account whose calendars are checked for changes, or empty for the default account.",
      }),
      ""
    ),
    watchCalendars: withDefault(
      Schema.Array(
        Schema.Struct({
          calendar: Schema.String.check(Schema.isMinLength(1)).annotate({
            title: "Calendar ID",
            description:
              "The calendar's ID from its settings in Google Calendar, or primary for the account's main calendar.",
          }),
          label: Schema.String.check(Schema.isMinLength(1)).annotate({
            title: "Calendar name",
            description:
              "Your own name for this calendar, different for each one, which reported changes carry instead of its ID.",
          }),
        })
      ).annotate({
        title: "Calendars to watch",
        description:
          "The calendars that are checked for changes, with an empty list stopping the checks.",
      }),
      [{ calendar: "primary", label: "primary" }]
    ),
  }),
});
