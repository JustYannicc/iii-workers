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
        description: "Refuse to silence alerts for longer than this.",
        title: "Longest silence (hours)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(24 * 7))),
    queryRows: between(1, 100_000)
      .annotate({
        description:
          "How many rows of each series a query returns when a call does not say.",
        title: "Rows per series",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(500))),
    silenceAuthor: Schema.NonEmptyString.annotate({
      description:
        "The name Grafana shows as the creator of a silence when a call does not say.",
      title: "Silence author",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("an agent"))),
  }),
});
