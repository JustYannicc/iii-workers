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
    "How often to check Luma for changes, whose events to follow, and which public events to alert you about.",
  schema: Schema.Struct({
    alerts: withDefault(alerts, {}),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 0 })
      ).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check Luma for changes to events and guests, with 0 stopping the checks.",
      }),
      10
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
    hostAccounts: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        title: "Accounts to watch",
        description:
          "The Luma Plus calendar accounts whose events and guests are checked for changes, or empty for the default account.",
      }),
      []
    ),
    quoteMinutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 120, minimum: 1 })).annotate(
        {
          title: "Quote valid for (minutes)",
          description:
            "How long a quote can be used before you need a new one.",
        }
      ),
      15
    ),
    mostHostedEvents: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 0 })).annotate({
        title: "Events checked for guests",
        description:
          "How many current and coming events of each hosted calendar have their guests checked, soonest first, with 0 checking no guests.",
      }),
      20
    ),
  }),
});
