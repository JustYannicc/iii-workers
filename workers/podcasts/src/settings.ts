// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const whole = (
  title: string,
  description: string,
  fallback: number,
  [minimum, maximum]: readonly [number, number]
) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }))
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(fallback)));

export const settings = defineSettings({
  description:
    "How podcast feeds are read, how new episodes are reported, and where copies of episodes are kept.",
  schema: Schema.Struct({
    bucket: Schema.NonEmptyString.annotate({
      description:
        "The storage bucket copies of episodes go into, which must already exist.",
      title: "Bucket for copies",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("media"))),
    due_limit: whole(
      "New episodes waiting (most)",
      "How many new episodes may wait to be reported before no more are looked for.",
      1000,
      [1, 100_000]
    ),
    event_attempts: whole(
      "Tries to report an episode",
      "How often a new episode is reported again after a failure before it is passed over.",
      5,
      [1, 100]
    ),
    keep_copies_days: whole(
      "Keep copies for (days)",
      "How long the copy of an episode stays after it was last asked for.",
      14,
      [1, 3650]
    ),
    largest_feed_megabytes: whole(
      "Largest feed (megabytes)",
      "A feed larger than this is not read.",
      30,
      [1, 200]
    ),
    largest_recording_megabytes: whole(
      "Largest recording (megabytes)",
      "An episode larger than this is not copied.",
      1000,
      [1, 10_000]
    ),
    new_within_days: whole(
      "New means out within (days)",
      "An episode that appears in a feed but came out longer ago than this is kept and not reported as new.",
      14,
      [1, 3650]
    ),
    poll_seconds: whole(
      "Report new episodes every (seconds)",
      "How soon a new episode is reported once its feed was read.",
      30,
      [10, 86_400]
    ),
    prefix: Schema.String.annotate({
      description: "Where in the storage bucket copies of episodes go.",
      title: "Folder for copies",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("podcasts/"))),
    refresh_minutes: whole(
      "Read each feed every (minutes)",
      "How often each followed feed is read again for new episodes.",
      60,
      [5, 10_080]
    ),
    timeout_seconds: whole(
      "Wait for a host (seconds)",
      "How long a podcast host may take to send its feed, or stop for while it sends a recording.",
      20,
      [2, 25]
    ),
  }),
});
