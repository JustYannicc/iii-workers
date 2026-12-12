// What a person can change in iii while the worker runs: how long a quote of a purchase or refund
// holds before it has to be asked for again.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "How long a quote of sbb holds.",
  schema: Schema.Struct({
    quote_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "How many minutes a quote from sbb::tickets::quote, sbb::parking::quote or sbb::refunds::quote holds. After it, ask for a new one.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});
