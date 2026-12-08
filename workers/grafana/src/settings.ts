// What a person can change in iii while the worker runs. Every field has a default and a
// description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ maximum, minimum }));

export const settings = defineSettings({
  description: "How the grafana worker queries and silences.",
  schema: Schema.Struct({
    longestSilenceHours: between(1, 24 * 90)
      .annotate({
        description:
          "The longest silence grafana::silences::create sets, in hours. A longer one is refused.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24 * 7))),
    queryRows: between(1, 100_000)
      .annotate({
        description:
          "How many rows of each frame grafana::datasources::query and grafana::datasources::run return when the caller does not say. The rest are counted, not returned.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(500))),
    silenceAuthor: Schema.NonEmptyString.annotate({
      description:
        "Who a silence says created it when the caller does not say, as Grafana shows it.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("an agent"))),
  }),
});
