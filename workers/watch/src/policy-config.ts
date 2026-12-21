import * as Schema from "effect/Schema";

import { Destination } from "./notice.ts";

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
  delivery: Schema.NullOr(Destination),
  meteredProviders: Schema.optionalKey(
    Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._:-]{1,96}$/u))
    ).check(Schema.isMinLength(1), Schema.isMaxLength(64), Schema.isUnique())
  ),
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
      if (
        config.delivery &&
        (config.delivery.providers.includes("pool") ||
          !URL.canParse(config.delivery.signInUrl) ||
          !URL.canParse(config.delivery.runbookUrl))
      ) {
        return null;
      }
      if (Object.hasOwn(config.policy, "meteredProviders")) {
        return null;
      }
      // Keep legacy parsing when the private monitor has no scope. A
      // duplicate key must never replace an explicitly required provider.
      if (
        (config.meteredProviders !== undefined || config.delivery !== null) &&
        (text.includes("\uFFFD") ||
          JSON.stringify(config).replaceAll(/[ \t\r\n]/gu, "") !==
            text.trim().replaceAll(/[ \t\r\n]/gu, "") ||
          config.meteredProviders?.includes("pool") === true)
      ) {
        return null;
      }
      if (config.meteredProviders !== undefined || config.delivery !== null) {
        Schema.decodeUnknownSync(RuntimeConfig, { onExcessProperty: "error" })(
          config
        );
      }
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
