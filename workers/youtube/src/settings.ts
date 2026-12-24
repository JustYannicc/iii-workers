// What a person can change in iii while the worker runs, with `configuration::set` on the entry
// `youtube`. Most are about YouTube's quota: 10,000 units a day for the whole OAuth project,
// shared by every account and every call, and 100 searches a day in a bucket of their own, both
// reset at midnight Pacific time (https://developers.google.com/youtube/v3/determine_quota_cost).
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How youtube reads from YouTube, how much of the daily quota it may spend, and how often it looks for new uploads and live streams.",
  schema: Schema.Struct({
    check_every_minutes: withDefault(
      between(0, 1440).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check YouTube for new uploads and live streams, which spends quota each time, with 0 stopping the checks.",
      }),
      60
    ),
    concurrency: withDefault(
      between(1, 20).annotate({
        title: "Requests at once",
        description:
          "How many requests one call sends to YouTube at the same time.",
      }),
      8
    ),
    daily_searches: withDefault(
      between(0, 100_000).annotate({
        title: "Daily search limit",
        description:
          "How many YouTube searches all accounts together may make in a day before more are refused.",
      }),
      100
    ),
    daily_units: withDefault(
      between(0, 10_000_000).annotate({
        title: "Daily quota limit (units)",
        description:
          "How many YouTube quota units all accounts together may spend in a day before more requests are refused.",
      }),
      10_000
    ),
    event_attempts: withDefault(
      between(1, 100).annotate({
        title: "Delivery attempts",
        description:
          "Stop retrying a change after this many attempts with an uncertain result.",
      }),
      3
    ),
    look_share_percent: withDefault(
      between(0, 100).annotate({
        title: "Quota share for checks (percent)",
        description:
          "How much of the daily quota limit the checks for new uploads and live streams may spend, leaving the rest for other calls.",
      }),
      50
    ),
    most_due: withDefault(
      between(1, 5000).annotate({
        title: "Waiting changes",
        description:
          "Hold back new changes while this many are waiting for delivery.",
      }),
      1000
    ),
    raises_per_look: withDefault(
      between(1, 1000).annotate({
        title: "Changes sent per check",
        description:
          "How many waiting changes one check sends, leaving the rest for the next one.",
      }),
      25
    ),
    releases_cache_minutes: withDefault(
      between(0, 1440).annotate({
        title: "New releases kept for (minutes)",
        description:
          "How long the list of new videos is kept for its later pages, with 0 reading the channels again and spending quota for every page.",
      }),
      30
    ),
    releases_most_channels: withDefault(
      between(1, 400).annotate({
        title: "Channels per check",
        description:
          "How many subscribed channels, the most active first, are read for new videos in one check or one page of new releases, at about one quota unit each.",
      }),
      100
    ),
    search_results: withDefault(
      between(1, 50).annotate({
        title: "Search results",
        description:
          "How many videos a search returns when a call does not say.",
      }),
      10
    ),
    watch_accounts: withDefault(
      Schema.Array(Schema.String).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose subscribed channels are checked for changes, or empty for the default account.",
      }),
      []
    ),
  }),
});
