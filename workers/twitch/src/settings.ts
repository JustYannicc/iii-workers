// What a person can change in iii while the worker runs, with configuration::set.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { VideoType } from "./shapes.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How the twitch worker asks Twitch: how many requests it has at Twitch at once, how far apart, how long a walk of followed channels is kept, what counts as a new release, and how the events of followed channels are looked for.",
  schema: Schema.Struct({
    check_paid_subscriptions: withDefault(
      Schema.Boolean.annotate({
        title: "Check paid subscriptions",
        description:
          "Check whether you also pay for each followed channel when your subscriptions are listed, at one extra request to Twitch per channel.",
      }),
      true
    ),
    pace_ms: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 5000, minimum: 0 })
      ).annotate({
        title: "Minimum gap between requests (milliseconds)",
        description:
          "How long to wait between two requests to Twitch for one account, with 0 for no wait.",
      }),
      75
    ),
    release_cache_seconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        title: "New releases kept for (seconds)",
        description:
          "How long the list of what came out is kept before Twitch is asked again, which also delays news of channels going live, with 0 asking every time.",
      }),
      300
    ),
    release_most_channels: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 300, minimum: 1 })).annotate(
        {
          title: "Channels per check",
          description:
            "How many followed channels, the most recently followed first, are read for new videos in one check or one page of new releases.",
        }
      ),
      100
    ),
    release_video_types: withDefault(
      Schema.Array(VideoType).check(Schema.isMinLength(1)).annotate({
        title: "Videos that count as releases",
        description:
          "Choose what counts as a new release: archive is past broadcasts, which are no longer reported as changes without it, highlight is highlights and upload is uploaded videos.",
      }),
      ["archive", "highlight", "upload"]
    ),
    release_videos_per_channel: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Newest videos per channel",
          description:
            "How many of each channel's newest videos of a kind are checked for new releases, with any beyond that left out however recent.",
        }
      ),
      20
    ),
    events_account: withDefault(
      Schema.String.annotate({
        title: "Account to watch",
        description:
          "The account whose followed channels are checked for changes, or empty for the default account.",
      }),
      ""
    ),
    events_poll_minutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1440, minimum: 1 })
      ).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check Twitch for followed channels going live and new past broadcasts.",
      }),
      5
    ),
    event_attempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
        }
      ),
      3
    ),
    events_due_limit: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      }),
      1000
    ),
    events_raises_per_look: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({
        title: "Changes sent per check",
        description:
          "How many waiting changes one check sends, leaving the rest for the next one.",
      }),
      25
    ),
    concurrent_requests: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })).annotate({
        title: "Requests at once",
        description:
          "How many requests one call sends to Twitch at the same time.",
      }),
      8
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
