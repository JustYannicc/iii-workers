import { BigDecimal, Rational } from "effect";

import type { EnrollmentTimeline } from "./history.ts";
import type { ProjectionProvider } from "./projection.ts";
import type { Reading } from "./readings.ts";

export interface MinimumTemplate {
  readonly account: string;
  readonly familyModels?: readonly string[];
}

// Use every boundary in the verified roster, even a dip between polls.
// Apply changes at the same instant together, across all teams.
export const enoughEnrolled = (
  roster: EnrollmentTimeline,
  from: number,
  to: number
) => {
  if (roster.since > from || from >= to) {
    return false;
  }
  const changes = new Map<number, number>();
  for (const interval of roster.intervals) {
    const start = Math.max(from, interval.from);
    const end = Math.min(to, interval.to ?? to);
    if (start < end) {
      changes.set(start, (changes.get(start) ?? 0) + interval.enrolled);
      if (end < to) {
        changes.set(end, (changes.get(end) ?? 0) - interval.enrolled);
      }
    }
  }
  let count = 0;
  if (!changes.has(from)) {
    return false;
  }
  for (const [, delta] of [...changes].toSorted(([a], [b]) => a - b)) {
    count += delta;
    if (!Number.isSafeInteger(count) || count < 3) {
      return false;
    }
  }
  return true;
};

export const minimumTemplate = (
  inventory: Reading,
  provider: string,
  account: string | undefined,
  named: boolean
): MinimumTemplate | undefined => {
  if (
    account === undefined ||
    account === "" ||
    (provider === "claude" && !named)
  ) {
    return;
  }
  const routes = inventory.routes.filter(
    (route) => route.provider === provider
  );
  if (routes.some((route) => route.billing !== "quota")) {
    return;
  }
  const models = routes
    .filter((r) => r.account === account && r.connected && r.healthy)
    .map((r) => r.model);
  return models.length
    ? { account, ...(named && { familyModels: models }) }
    : undefined;
};

const amount = (n: number) =>
  Rational.fromBigDecimal(BigDecimal.fromNumberUnsafe(n));
const positive = (n: number) => Number.isFinite(n) && n > 0;

// Divide by the template first. All sizes now see the same tenth of an
// account per person. Rounding down can only weaken a necessary constraint.
const tenthsPerPerson = (
  rate: Rational.Rational,
  template: Rational.Rational
) => {
  const perPerson = Rational.divideUnsafe(rate, template);
  return (perPerson.numerator * 10n) / perPerson.denominator;
};

const extraAccounts = (
  rate: Rational.Rational,
  current: Rational.Rational,
  template: Rational.Rational,
  headcount: number,
  usable: Rational.Rational
) => {
  const tenths = tenthsPerPerson(rate, template);
  const demand = Rational.makeUnsafe(tenths * BigInt(headcount), 10n);
  const extra = Rational.subtract(
    Rational.divideUnsafe(demand, usable),
    Rational.divideUnsafe(current, template)
  );
  return Rational.isPositive(extra)
    ? Number((extra.numerator + extra.denominator - 1n) / extra.denominator)
    : 0;
};

// The dial can bound the existing supply without a template to buy more.
export const weeklySupply = (provider: ProjectionProvider) => {
  const limits = provider.weeklyLimits;
  if (limits) {
    return limits.length && limits.every(positive)
      ? Rational.sumAll(limits.map(amount))
      : undefined;
  }
  const limit = provider.weeklyCapacityPerAccount;
  if (limit === null || !positive(limit)) {
    return;
  }
  return Rational.multiply(
    amount(limit),
    amount(provider.sharedCapacity ? 1 : provider.healthy)
  );
};

const supply = (provider: ProjectionProvider, account: string) => {
  const current = weeklySupply(provider);
  if (!current) {
    return;
  }
  if (provider.weeklyLimits) {
    const limits = provider.weeklyByAccount?.get(account);
    if (
      limits === undefined ||
      limits.length === 0 ||
      !limits.every(positive)
    ) {
      return;
    }
    return { current, template: Rational.sumAll(limits.map(amount)) };
  }
  const limit = provider.weeklyCapacityPerAccount;
  return limit === null ? undefined : { current, template: amount(limit) };
};

// The verified Claude layout gives each eligible slot the same counter.
// As in measurePeaks, parts crossing a week boundary share one allowance.
// Overlapping counters constrain the same accounts, so take the maximum.
const familyMinimum = (
  provider: ProjectionProvider,
  models: readonly string[],
  headcount: number,
  usable: Rational.Rational
) => {
  const carried = new Map<string, Rational.Rational>();
  let extra = 0;
  for (const period of provider.periods) {
    for (const peak of period.peaks) {
      if (peak.weekly !== true) {
        continue;
      }
      const limit = peak.capacityPerAccount;
      const eligible = peak.models;
      if (
        !eligible ||
        eligible.length === 0 ||
        !provider.healthyModels ||
        peak.shared === true ||
        peak.pool !== undefined ||
        limit === null ||
        !positive(limit) ||
        !Number.isSafeInteger(peak.demand) ||
        peak.demand < 0 ||
        !positive(peak.enrolled)
      ) {
        return;
      }
      const count = provider.healthyModels.filter((slot) =>
        eligible.some((m) => slot.has(m))
      ).length;
      let rate = Rational.divideUnsafe(
        amount(peak.demand),
        amount(peak.enrolled)
      );
      if (peak.crossing !== undefined) {
        rate = Rational.sum(carried.get(peak.crossing) ?? amount(0), rate);
        carried.set(peak.crossing, rate);
      }
      const needed = extraAccounts(
        rate,
        Rational.multiply(amount(limit), amount(count)),
        amount(limit),
        headcount,
        usable
      );
      if (needed && !eligible.some((m) => models.includes(m))) {
        return;
      }
      extra = Math.max(extra, needed);
    }
  }
  return extra;
};

/** How many accounts the week alone needs, whatever the five hours do. Rounded
 * as the minimum below, so it never lies above the measured need. */
export const weekNeeds = (
  provider: ProjectionProvider,
  rate: Rational.Rational | null,
  headcount: number,
  reserve: number
) => {
  const limit = provider.weeklyCapacityPerAccount;
  if (!rate || limit === null || !positive(limit) || headcount < 1) {
    return;
  }
  const tenths = tenthsPerPerson(rate, amount(limit));
  const { numerator, denominator } = Rational.divideUnsafe(
    Rational.makeUnsafe(tenths * BigInt(headcount), 10n),
    Rational.subtract(amount(1), amount(reserve))
  );
  const needed = Number((numerator + denominator - 1n) / denominator);
  return Number.isSafeInteger(needed) && needed > 0 ? needed : undefined;
};

export const weeklyMinimum = (
  provider: ProjectionProvider,
  rate: Rational.Rational | null,
  headcount: number,
  reserve: number
) => {
  const ref = provider.minimumTemplate;
  if (
    !ref ||
    !rate ||
    provider.sharedCapacity ||
    provider.metered === true ||
    provider.healthy !== provider.paid ||
    !Number.isSafeInteger(headcount) ||
    headcount < 3 ||
    !Number.isFinite(reserve) ||
    reserve < 0 ||
    reserve >= 1
  ) {
    return;
  }
  const limits = supply(provider, ref.account);
  if (!limits) {
    return;
  }
  const usable = Rational.subtract(amount(1), amount(reserve));
  const weekly = extraAccounts(
    rate,
    limits.current,
    limits.template,
    headcount,
    usable
  );
  const family = ref.familyModels
    ? familyMinimum(provider, ref.familyModels, headcount, usable)
    : 0;
  if (family === undefined) {
    return;
  }
  const total = provider.paid + Math.max(weekly, family);
  if (total > provider.paid) {
    return Number.isSafeInteger(total) ? total : undefined;
  }
  // Positive rounded use proves one account, never the entire paid fleet.
  // A rate below one tenth must remain indistinguishable from zero.
  return tenthsPerPerson(rate, limits.template) > 0n ? 1 : undefined;
};
