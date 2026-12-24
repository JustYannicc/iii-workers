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
    onlyReads: Schema.Boolean.annotate({
      description:
        "Automations may only read, and tell you something: nothing that changes, sends to somebody else or opens a web address. Turn it off once the engine's rules ask you about each address an automation opens.",
      title: "Automations only read and tell you",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    model: Schema.String.annotate({
      description:
        "The model for the steps of an automation that need a judgment or a text, or empty for the default model of the first account that is set up.",
      title: "Model for thinking steps",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    mostRunsPerHour: Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(10_000)
    )
      .annotate({
        description:
          "An automation that starts more often than this is paused and you are told, unless it has a limit of its own.",
        title: "Most runs of one automation per hour",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  }),
});
