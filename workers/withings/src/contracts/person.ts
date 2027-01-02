// What the person set or decides in Withings: their goals, and whether a weigh-in the scale could
// not attribute is theirs, the one change Withings' public API lets an app make.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { account, Failure, optional } from "./shared.ts";

export const getGoals = defineFunction({
  title: "Show your goals",
  description:
    "The goals the person set in Withings: steps a day, sleep a night, and a target weight.",
  error: Failure,
  id: "withings::goals::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({
    sleep_seconds: optional(Schema.Finite, "Sleep a night."),
    steps: optional(Schema.Finite, "Steps a day."),
    weight_kg: optional(Schema.Finite, "The target weight."),
  }),
  readOnly: true,
});

export const confirmMeasures = defineFunction({
  title: "Say whether a measurement is yours",
  description:
    "Answers Withings' question whether a measure group the scale could not attribute (attrib 1 in withings::measures::list) is the person's, as its app asks after someone else steps on the scale. Changes their record in Withings; what Withings does with a group answered false is its own.",
  error: Failure,
  id: "withings::measures::confirm",
  input: takesOnly(
    Schema.Struct({
      account,
      group: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "The group's id from withings::measures::list.",
      }),
      theirs: Schema.Boolean.annotate({
        description:
          "true when it is the person's own measurement, false when it is not.",
      }),
    })
  ),
  output: Schema.Struct({
    group: Schema.Int,
    theirs: Schema.Boolean,
  }),
  // Changes only the person's own Withings record.
  onBehalf: "nobody_else",
});
