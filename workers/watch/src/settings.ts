import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description: "Plan for shared capacity and check recent provider failures.",
  schema: Schema.Struct({
    reserve: Schema.Finite.check(
      Schema.isBetween({ minimum: 0, maximum: 0.99 })
    )
      .annotate({
        title: "Capacity reserve (fraction)",
        description:
          "Keep this share of every independent limit available when projecting demand.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.2))),
    failureRate: Schema.Finite.check(
      Schema.isBetween({ minimum: 0, maximum: 1 })
    )
      .annotate({
        title: "Failure threshold (fraction)",
        description:
          "Warn when this share of requests fails over a completed 15-minute interval.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0.05))),
    retentionDays: Schema.Int.check(
      Schema.isBetween({ minimum: 15, maximum: 90 })
    )
      .annotate({
        title: "Quota and readiness history (days)",
        description:
          "Keep this many days of quota readings and gateway readiness samples.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(36))),
  }),
});
