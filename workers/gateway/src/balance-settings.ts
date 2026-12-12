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
      description:
        "The least the time to a reset counts as. Higher makes the last minutes before a reset less extreme.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(60))),
  pins: Schema.Record(Schema.String, Pin)
    .annotate({
      description:
        "Per account, by the index gateway::accounts::list reports: a fixed share in percent, or skip",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  planSize: Schema.Boolean.annotate({
    description:
      "On: what is left is multiplied by the plan's size (20 for a Max 20x plan, else 1), so a large plan gets a larger share",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  reservePercent: Schema.Finite.check(
    Schema.isBetween({ maximum: 100, minimum: 0 })
  )
    .annotate({
      description:
        "An account with less than this percent left gets no share. 0 uses each account up.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  unknown: Schema.Literals(["even", "average"])
    .annotate({
      description:
        "What an account without a valid reading does: even shares its whole vendor evenly; average gives only that account the average share",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("even" as const))),
  window: Schema.Literals(["long", "short"])
    .annotate({
      description:
        "Which limit feeds the rule: long is the longest window an account reports (the week), short the shortest",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("long" as const))),
});
export type RuleParameters = typeof RuleSettings.Type;

export const BalanceSettings = Schema.Struct({
  ...RuleSettings.fields,
  mode: Schema.Record(Schema.String, Mode)
    .annotate({
      description: "Set each vendor to off or watch. The default is watch.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  rule: Schema.NonEmptyString.annotate({
    description:
      "The function that works the shares out, with gateway::balance::shares's input and output. Other function ids must be listed in GATEWAY_BALANCE_RULES.",
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(SHARES_ID))),
  staleMinutes: Schema.Int.check(
    Schema.isBetween({ maximum: 1440, minimum: 1 })
  )
    .annotate({
      description:
        "When a request arrives and the shares are older than this, they are worked out again (without holding up the request)",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
});
export type BalanceValues = typeof BalanceSettings.Type;

/** Every balance setting at its default, for tests and fixed settings. */
export const balanceDefaults: BalanceValues = Schema.decodeUnknownSync(
  BalanceSettings
)({});

/** The vendor's mode as set: watch when the vendor is not named. */
export const modeOf = (settings: BalanceValues, kind: string): ModeName =>
  settings.mode[kind] ?? "watch";
