import { BigDecimal, Rational } from "effect";

import { refusedRate } from "./projection.ts";
import type { ProjectionProvider } from "./projection.ts";
import { weeklyMinimum, weeklySupply } from "./weekly-minimum.ts";

const amount = (n: number) =>
  Rational.fromBigDecimal(BigDecimal.fromNumberUnsafe(n));

// Weekly supply is a necessary constraint even if extra work changes the
// selector's placement. Never turn a failed placement into an upper bound.
export const refusedShare = (
  provider: ProjectionProvider,
  enrolled: number,
  reserve: number
) => {
  const rate = refusedRate(provider);
  if (
    !rate ||
    !Number.isSafeInteger(enrolled) ||
    enrolled < 3 ||
    !Number.isFinite(reserve) ||
    reserve < 0 ||
    reserve >= 1
  ) {
    return;
  }
  const supply = weeklySupply(provider);
  if (!supply || !Rational.isPositive(supply)) {
    return;
  }
  const needed = (held: number) =>
    Math.max(
      0,
      (weeklyMinimum(provider, rate, enrolled, held) ?? 0) - provider.paid
    );
  const additionalAtZero = needed(0);
  const additional = reserve === 0 ? additionalAtZero : needed(reserve);
  const used = Rational.divideUnsafe(
    Rational.multiply(rate, amount(enrolled)),
    supply
  );
  // Round spare up. Rounding down could understate the upper limit.
  const spent = Number((used.numerator * 100n) / used.denominator);
  const sparePercent = additionalAtZero > 0 ? 0 : Math.max(0, 100 - spent);
  const reservePercent = Math.floor(reserve * 100 + Number.EPSILON * 100);
  const above = sparePercent > reservePercent ? "above" : "at";
  return {
    upperBound: true,
    sparePercent,
    reservePercent,
    distancePoints: Math.abs(sparePercent - reservePercent),
    relation: sparePercent < reservePercent || additional > 0 ? "below" : above,
    additional,
    additionalAtZero,
    bound: "weekly",
    window: "week",
    bindingAt: null,
  } as const;
};
