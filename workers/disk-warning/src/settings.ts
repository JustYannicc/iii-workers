import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const positive = (value: number, title: string, description: string) =>
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000_000 }))
    .annotate({ title, description })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "When to warn about the root disk. Urgent warnings take precedence.",
  schema: Schema.Struct({
    warnGiB: positive(100, "Low space (GiB)", "Warn below this many free GiB."),
    urgentGiB: positive(
      40,
      "Urgent (GiB)",
      "Send an urgent warning below this many free GiB."
    ),
    days: positive(
      7,
      "Forecast (days)",
      "Warn when recent growth would fill the disk within this many days."
    ),
  }),
});
