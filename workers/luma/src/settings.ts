// How often to look for changes, how much to read and which events to tell the person about.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { PublicFeedId } from "./contracts/shapes.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const alerts = Schema.Struct({
  on: withDefault(
    Schema.Boolean.annotate({
      title: "Send alerts",
      description: "Tell you when a new public event matches an interest.",
    }),
    false
  ),
  interests: withDefault(
    Schema.Array(Schema.NonEmptyString).annotate({
      title: "Interests",
      description:
        "Match whole words or phrases in the name or place, leaving this empty to stop all alerts.",
    }),
    []
  ),
  sources: withDefault(
    Schema.Array(PublicFeedId).annotate({
      title: "Watched feeds",
      description:
        "Limit alerts to these calendar or Discover IDs, or leave empty for all watched public feeds.",
    }),
    []
  ),
  mostPerDay: withDefault(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      title: "Maximum alerts per 24 hours",
      description: "Drop alerts and updates above this rolling limit.",
    }),
    10
  ),
  updates: withDefault(
    Schema.Boolean.annotate({
      title: "Time and place updates",
      description:
        "Tell you when the time or place changes for an event you were alerted about.",
    }),
    false
  ),
}).annotate({
  title: "Public event alerts",
  description: "Choose which new events to hear about through notify.",
});

export type Alerts = typeof alerts.Type;

export const settings = defineSettings({
  description:
    "How often luma looks for changes to raise as luma::on-change and which public events to alert you about.",
  schema: Schema.Struct({
    alerts: withDefault(alerts, {}),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 0 })
      ).annotate({
        description:
          "Minutes between two looks for changes; 0 stops looking (luma::watch::check still runs when called). Luma allows 200 API requests a minute per calendar.",
      }),
      10
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many times a look raises a luma::on-change whose raise may have landed (it timed out) before it gives up on it and says gave_up; a raise the engine refused is raised again without bound.",
        }
      ),
      5
    ),
    hostAccounts: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "Which connected Luma calendars (connect account names) to watch for guests and changes to their events. Empty: the default account, when one is connected.",
      }),
      []
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 120, minimum: 1 })).annotate(
        {
          description:
            "How long a quote from luma::prepare holds before the action must be prepared again.",
        }
      ),
      15
    ),
    mostHostedEvents: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 0 })).annotate({
        description:
          "How many events of each hosted calendar, running or to come, a look reads the guests of, soonest first.",
      }),
      20
    ),
  }),
});
