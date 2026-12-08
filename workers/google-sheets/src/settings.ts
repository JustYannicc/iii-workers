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
        description:
          "Most cells one read returns, over all its ranges. Whole rows are kept up to it (at least one), the answer says truncated, and rest_range names what was left out.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10_000))),
  }),
});

export type SheetsSettings = typeof settings.schema.Type;
