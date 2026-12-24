import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Mode = Schema.Literals(["off", "watch"]).annotate({
  description:
    "Off skips the vendor. Watch works out and keeps the shares for display.",
});
export type ModeName = typeof Mode.Type;

export const SHARES_ID = "gateway::balance::shares";

const Pin = Schema.Union([
  Schema.Finite.check(Schema.isBetween({ maximum: 100, minimum: 0 })),
  Schema.Literal("skip"),
]).annotate({
  description:
    "A fixed share in percent of its vendor's new conversations, or skip for none, whatever its reading says",
});

/** The rule's own parameters: what `gateway::balance::shares` (or a replacement) is given. */
export const RuleSettings = Schema.Struct({
  minTimeSeconds: Schema.Int.check(
    Schema.isBetween({ maximum: 86_400, minimum: 1 })
  )
    .annotate({
      title: "Minimum time until reset (seconds)",
      description:
        "A larger minimum keeps suggested shares steadier just before a limit resets.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  pins: Schema.Record(Schema.String, Pin)
    .annotate({
      title: "Fixed account shares (%)",
      description:
        "Enter a percentage by account index or choose skip to exclude that account.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  planSize: Schema.Boolean.annotate({
    title: "Weight shares by plan size",
    description:
      "Give larger plans a higher share based on their remaining capacity.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  reservePercent: Schema.Finite.check(
    Schema.isBetween({ maximum: 100, minimum: 0 })
  )
    .annotate({
      title: "Minimum remaining capacity (%)",
      description:
        "Accounts below this threshold get no suggested traffic unless they have a fixed share.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  unknown: Schema.Literals(["even", "average"])
    .annotate({
      title: "Missing usage readings",
      description:
        "Choose even to split the provider’s traffic equally or average to give only the missing account an average share.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("even" as const))),
  window: Schema.Literals(["long", "short"])
    .annotate({
      title: "Usage limit window",
      description:
        "Choose long to use the longest reported limit period or short to use the shortest.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("long" as const))),
});
export type RuleParameters = typeof RuleSettings.Type;

export const BalanceSettings = Schema.Struct({
  ...RuleSettings.fields,
  mode: Schema.Record(Schema.String, Mode)
    .annotate({
      title: "Tracking by provider",
      description:
        "Use watch to calculate suggested shares or off to skip a provider, with watch as the default.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  // Optional without a default filled in: a stored value from before they existed reads back as it
  // is, which a team's release check holds.
  minChange: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
      title: "Smallest change of a share to write (points of 100)",
      description:
        "A larger number writes to the proxy less often once shares are applied, and 5 is used when this is empty.",
    })
  ),
  minWriteGapSeconds: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ maximum: 86_400, minimum: 0 })
    ).annotate({
      title: "Shortest time between writes (seconds)",
      description:
        "Shares that change sooner wait, since every write makes the proxy count its requests from zero, and 60 is used when this is empty.",
    })
  ),
  rule: Schema.NonEmptyString.annotate({
    title: "Balancing function",
    description:
      "Choose the built-in calculation or a replacement approved by the host.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(SHARES_ID))),
  staleMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 1440, minimum: 1 })
  )
    .annotate({
      title: "Refresh suggested shares after (minutes)",
      description:
        "The next request triggers a background calculation once the shares are this old.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
});
export type BalanceValues = typeof BalanceSettings.Type;

/** What applying shares goes by when a person set nothing. */
export const MIN_CHANGE = 5;
export const MIN_WRITE_GAP_SECONDS = 60;

/** Every balance setting at its default, for tests and fixed settings. */
export const balanceDefaults: BalanceValues = Schema.decodeUnknownSync(
  BalanceSettings
)({});

/** The vendor's mode as set: watch when the vendor is not named. */
export const modeOf = (settings: BalanceValues, kind: string): ModeName =>
  settings.mode[kind] ?? "watch";
