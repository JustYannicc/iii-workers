// What a person can change in iii while the worker runs, with configuration::set.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

import { VideoType } from "./shapes.ts";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How the twitch worker asks Twitch: how many requests it has at Twitch at once, how far apart, how long a walk of followed channels is kept, and what counts as a new release.",
  schema: Schema.Struct({
    check_paid_subscriptions: withDefault(
      Schema.Boolean.annotate({
        description:
          "Whether subscriptions::list asks Twitch, one request per followed channel, whether the person also pays for it.",
      }),
      true
    ),
    pace_ms: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 5000, minimum: 0 })
      ).annotate({
        description:
          "The least time between two of this worker's requests to Twitch for one account, across every call, in milliseconds; 0 for no pace. Twitch allows 800 a minute, one each 75 ms.",
      }),
      75
    ),
    release_cache_seconds: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 3600, minimum: 0 })
      ).annotate({
        description:
          "How long a walk of followed channels for what came out is kept per account and read again by the next releases page or call, in seconds; 0 reads Twitch every time.",
      }),
      300
    ),
    release_most_channels: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 300, minimum: 1 })).annotate(
        {
          description:
            "How many followed channels releases::list looks through for new videos, the most recently followed first, 300 at most so a call fits Twitch's 800 requests a minute; past about 150, raise watching's service_timeout_seconds too (25 at most). Each costs one request for every kind in release_video_types (two when all three are wanted: all of them, and past broadcasts on their own), and the watching layer waits only its service_timeout_seconds for all of them.",
        }
      ),
      100
    ),
    release_video_types: withDefault(
      Schema.Array(VideoType).check(Schema.isMinLength(1)).annotate({
        description:
          "Which videos count as releases: archive (past broadcasts), highlight, upload.",
      }),
      ["archive", "highlight", "upload"]
    ),
    release_videos_per_channel: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many of each followed channel's newest videos releases::list looks at, per kind asked for (all three kinds are asked as all of them, and past broadcasts on their own). Videos past these are left out, however new.",
        }
      ),
      20
    ),
    concurrent_requests: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 20, minimum: 1 })).annotate({
        description:
          "How many requests one call has at Twitch at once. Twitch allows 800 a minute per signed-in person, shared by every call. During releases a channel Twitch will not give is left out, but its limit or an outage fails the call; during a paid check any refusal only leaves that channel's paid out.",
      }),
      8
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
