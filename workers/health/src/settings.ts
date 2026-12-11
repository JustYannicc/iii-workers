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
          "Most pulls of one source in one sync; a source with more history goes on at the next sync.",
      }),
      20
    ),
    page_size: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_000, minimum: 1 })
      ).annotate({
        description:
          "How many samples or changes one page holds unless the caller says.",
      }),
      1000
    ),
    priority: withDefault(
      Schema.Record(Schema.String, Schema.Array(Provider)).annotate({
        description:
          "Per kind (or sleep, workout), the providers whose value a day takes, first wins; default for the rest. A provider not named comes last.",
      }),
      DEFAULT_PRIORITY
    ),
    sleep_need_minutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 900, minimum: 180 })
      ).annotate({
        description:
          "How much sleep the person needs a night, in minutes; health::sleep::stats counts debt against it.",
      }),
      480
    ),
    sleep_repay_cap_minutes: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          description:
            "The most sleep debt one night of extra sleep can repay, in minutes.",
        }
      ),
      60
    ),
    sleep_repay_ratio: withDefault(
      Schema.Finite.check(
        Schema.isBetween({ maximum: 1, minimum: 0 })
      ).annotate({
        description:
          "How much of a night's extra sleep repays debt: 0.7 repays 42 of 60 extra minutes.",
      }),
      0.7
    ),
    sync_every_minutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 0 })
      ).annotate({
        description:
          "How often each source is pulled, checked every 15 minutes; 0 stops the schedule.",
      }),
      60
    ),
    time_zone: withDefault(
      Schema.String.check(
        Schema.isPattern(/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/u)
      ).annotate({
        description:
          "The IANA time zone a record is taken to be in when it names no offset and no zone, such as Europe/Berlin.",
      }),
      "UTC"
    ),
  }),
});

export type Settings = typeof settings.schema.Type;
