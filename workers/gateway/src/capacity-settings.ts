// The settings of the accounts' readings and the runway read from them.
import { Effect, Schema } from "effect";

export const defaultWeeklyReservePercent = 10;

export const capacitySettings = {
  // Managed settings must round-trip without adding personal preferences.
  weeklyReservePercent: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 90 })).annotate({
      title: "Weekly reserve (%)",
      description:
        "Warn when the average weekly share left reaches this percentage, or set zero to disable the reserve.",
      default: defaultWeeklyReservePercent,
    })
  ),
  capacitySampleMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 120, minimum: 0 })
  )
    .annotate({
      title: "Account limit check interval (minutes)",
      description:
        "Choose how often to check each account's remaining capacity or set zero to stop updating the forecast with new readings.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  capacityPaceHours: Schema.Int.check(
    Schema.isBetween({ maximum: 48, minimum: 1 })
  )
    .annotate({
      title: "Usage history for the forecast (hours)",
      description:
        "The forecast uses this much recent history and discards readings older than twice this window.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(3))),
};

/** The defaults, for code and tests that build the settings by hand. */
export const capacityDefaults = {
  capacityPaceHours: 3,
  capacitySampleMinutes: 10,
};
