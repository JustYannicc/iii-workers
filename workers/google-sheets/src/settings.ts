// What a person can change in iii while the worker runs.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How much of a spreadsheet one answer of the google-sheets worker returns.",
  schema: Schema.Struct({
    maxCells: Schema.Int.check(
      Schema.isBetween({ maximum: 1_000_000, minimum: 100 })
    )
      .annotate({
        title: "Cells per answer",
        description:
          "How many cells of a spreadsheet one answer holds before the rest are cut off.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10_000))),
  }),
});

export type SheetsSettings = typeof settings.schema.Type;
