// What a person can change in iii while the worker runs: which sources are pulled and how often,
// which source wins a day, the time zone for records that name none, and page sizes.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Provider = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u)
);

/**
 * No provider is preferred until a person says so: a day's value then comes from a source's own
 * figure for the day, else the source with the most samples.
 */
export const DEFAULT_PRIORITY = {
  default: [],
} satisfies Record<string, readonly string[]>;

export const settings = defineSettings({
  description:
    "How often health pulls its sources, which source a day's value is taken from, the time zone for records that name none, and how much one page holds.",
  schema: Schema.Struct({
    pages_per_sync: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({
        description:
          "How many batches of data one check takes from each source, leaving the rest for the next one.",
        title: "Batches per check",
      }),
      20
    ),
    page_size: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_000, minimum: 1 })
      ).annotate({
        description:
          "How many measurements or changes a list returns when a call does not say.",
        title: "Results per page",
      }),
      1000
    ),
    priority: withDefault(
      Schema.Record(Schema.String, Schema.Array(Provider)).annotate({
        description:
          "Which workers a day's value comes from, first choice first, listed under a measurement such as steps, under sleep, or under default for all the rest.",
        title: "Preferred sources",
      }),
      DEFAULT_PRIORITY
    ),
    sleep_need_minutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 900, minimum: 180 })
      ).annotate({
        description:
          "How much sleep you need a night, which your sleep debt is counted against.",
        title: "Sleep needed per night (minutes)",
      }),
      480
    ),
    sleep_repay_cap_minutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          description:
            "The largest amount of sleep debt one long night can repay, with 0 meaning debt is never repaid.",
          title: "Most debt repaid per night (minutes)",
        }
      ),
      60
    ),
    sleep_repay_ratio: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 1, minimum: 0 })
      ).annotate({
        description:
          "How much of a night's extra sleep repays your sleep debt, where 0.7 repays 42 of 60 extra minutes and 0 repays none.",
        title: "Share of extra sleep that repays debt",
      }),
      0.7
    ),
    sync_every_minutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 0 })
      ).annotate({
        description:
          "How often to check each source for new data, with 0 stopping the checks.",
        title: "Check interval (minutes)",
      }),
      60
    ),
    time_zone: withDefault(
      Schema.String.check(
        Schema.isPattern(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u)
      ).annotate({
        description:
          "The time zone used for new data that comes without one, such as Europe/Berlin.",
        title: "Time zone",
      }),
      "UTC"
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
