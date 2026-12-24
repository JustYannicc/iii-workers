// What a person can change in iii while the worker runs: what a call gets when it does not say.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How many items a gitlab list returns, and how much of a job's log gitlab::job::log returns, when the caller does not say.",
  schema: Schema.Struct({
    logLines: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 100_000, minimum: 1 })
      ).annotate({
        description:
          "How many of the last lines of a job's log are returned when a call does not say.",
        title: "Job log length (lines)",
      }),
      200
    ),
    perPage: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many items a list returns when a call does not say.",
          title: "Results per page",
        }
      ),
      20
    ),
  }),
});
