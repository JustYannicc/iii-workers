// What a person may want to change about automations.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  chatModels: { model: "Automatic" },
  description: "Choose how automations run.",
  schema: Schema.Struct({
    keepDays: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(365)
    )
      .annotate({
        description:
          "Finished runs leave the list of runs after this many days.",
        title: "Keep finished runs (days)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    model: Schema.String.annotate({
      description:
        "The model that answers the steps of an automation that need a judgment or a text. Left empty, it is the default model of the first account that is set up.",
      title: "Model for thinking steps",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    mostRunsPerHour: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(10_000)
    )
      .annotate({
        description:
          "An automation that starts more often than this is switched off, so one that sets itself off again cannot go on forever.",
        title: "Most runs of one automation per hour",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  }),
});
