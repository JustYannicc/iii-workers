import * as Schema from "effect/Schema";

const cost = Schema.NullOr(
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
);
const rate = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const Policy = Schema.Struct({
  annualLimit: cost,
  failureRate: rate,
  otherMonthlyUsd: cost,
  prices: Schema.Array(
    Schema.Struct({
      provider: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9._-]{1,96}$/u)
      ),
      equivalentAccount: Schema.optionalKey(Schema.NonEmptyString),
      priceAsOf: Schema.NullOr(Schema.Int),
      monthlyUsdPerAccount: cost,
      fixedMonthlyUsd: cost,
    })
  ),
  reserve: rate.check(Schema.isLessThan(1)),
  weekStartsOn: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 })),
  zone: Schema.NonEmptyString,
});

// The monitor adds the reserve and failure threshold from worker settings.
const RuntimeConfig = Schema.Struct({
  delivery: Schema.Null,
  policy: Schema.Struct({
    annualLimit: Policy.fields.annualLimit,
    otherMonthlyUsd: Policy.fields.otherMonthlyUsd,
    prices: Policy.fields.prices,
    weekStartsOn: Policy.fields.weekStartsOn,
    zone: Policy.fields.zone,
  }),
});

export const parseWatchConfig = (text: string) => {
  try {
    const config: unknown = JSON.parse(text.trim());
    if (Schema.is(RuntimeConfig)(config)) {
      new Intl.DateTimeFormat("en-US", { timeZone: config.policy.zone }).format(
        0
      );
      return config;
    }
  } catch {
    // JSON and Intl errors can include the input.
  }
  return null;
};
