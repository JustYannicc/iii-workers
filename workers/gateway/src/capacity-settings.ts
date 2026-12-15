// The settings of the accounts' readings and the runway read from them.
import { Effect, Schema } from "effect";

export const capacitySettings = {
  capacitySampleMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 120, minimum: 0 })
  )
    .annotate({
      description:
        "Minutes between readings of every account's limits, which gateway::capacity::runway reads its pace from. 0 stops the readings.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  capacityPaceHours: Schema.Int.check(
    Schema.isBetween({ maximum: 48, minimum: 1 })
  )
    .annotate({
      description:
        "Hours of readings the pace of use is taken from. Readings older than twice this are dropped.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
};

/** The defaults, for code and tests that build the settings by hand. */
export const capacityDefaults = {
  capacityPaceHours: 3,
  capacitySampleMinutes: 10,
};
