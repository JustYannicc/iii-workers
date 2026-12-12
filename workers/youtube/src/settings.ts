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
      between(0, 1440)
        .check(
          Schema.makeFilter(
            (minutes: number) =>
              minutes % 5 === 0 ||
              "a multiple of 5: the schedule fires every five minutes"
          )
        )
        .annotate({
          description:
            "How often the subscribed channels are looked at for youtube::on-upload and youtube::on-live, in minutes: 0 never, else a multiple of 5, as the schedule fires every five minutes. Each look costs about as many quota units as releases_most_channels channels plus 5, per watched account: 100 channels every 60 minutes is about 2,500 units a day, and 400 every 5 minutes about 118,000.",
        }),
      60
    ),
    concurrency: withDefault(
      between(1, 20).annotate({
        description:
          "How many requests one call sends to YouTube at once, such as the channels read for what is new.",
      }),
      8
    ),
    daily_searches: withDefault(
      between(0, 100_000).annotate({
        description:
          "The most youtube::videos::search calls this engine makes a day; YouTube gives a project 100. Past it, a search is refused with QuotaBudgetSpent before it is sent.",
      }),
      100
    ),
    daily_units: withDefault(
      between(0, 10_000_000).annotate({
        description:
          "The most quota units this engine spends on YouTube a day, counted in iii's state; YouTube gives a project 10,000. Past it, a call is refused with QuotaBudgetSpent before anything is sent.",
      }),
      10_000
    ),
    look_share_percent: withDefault(
      between(0, 100).annotate({
        description:
          "The share of daily_units the look behind youtube::on-upload and youtube::on-live may spend in a day, in percent; the rest stays for the calls a person or an agent makes. Past it, a look is refused with QuotaBudgetSpent until midnight Pacific time.",
      }),
      50
    ),
    most_due: withDefault(
      between(1, 5000).annotate({
        description:
          "How many events of one account may be on the due list at once: each event a look raises takes a place until it lands, so a look raises no more new events than there is room for, and leaves the rest for a later look. When that many wait after failed raises, the look holds: it raises only those, records nothing new and says due_full, until the engine takes them. Each look reads their details again, 1 quota unit per 50 of the look's share: 1,000 adds 20 a look.",
      }),
      1000
    ),
    raises_per_look: withDefault(
      between(1, 1000).annotate({
        description:
          "How many events one look raises at most, each after its own claim on the due list: it bounds a look's time and its writes to iii's state. The rest stays for a later look, said as more_due.",
      }),
      25
    ),
    raises_for_new_percent: withDefault(
      between(0, 100).annotate({
        description:
          "The share of raises_per_look kept for new events while any wait, in percent, rounded up, and below 100 never all of them: what is due to be raised again takes the rest, and any the new ones leave. So events the engine keeps refusing, which stay due without bound, never hold new ones off. At 100, or with a look of one raise, the raises go to what is new while any waits: what is due then waits, counting no tries, for as long as new events keep coming.",
      }),
      20
    ),
    releases_cache_minutes: withDefault(
      between(0, 1440).annotate({
        description:
          "How long a walk for what is new is kept, so its later pages read no channel again; 0 keeps none.",
      }),
      30
    ),
    releases_most_channels: withDefault(
      between(1, 400).annotate({
        description:
          "How many subscribed channels one call for what is new reads, most active first, and how many the look for new uploads reads. Each costs about 1 quota unit, so 100 is about 106 units. A call has to finish inside the watching layer's service_timeout_seconds (20): raise that with this, and concurrency.",
      }),
      100
    ),
    search_results: withDefault(
      between(1, 50).annotate({
        description:
          "How many videos youtube::videos::search returns unless the call says. Every search is one of the daily_searches.",
      }),
      10
    ),
    watch_accounts: withDefault(
      Schema.Array(Schema.String).annotate({
        description:
          "The connected Google accounts looked at for youtube::on-upload and youtube::on-live, by name; the default account when empty.",
      }),
      []
    ),
  }),
});
