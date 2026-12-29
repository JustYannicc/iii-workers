import { BigDecimal, Rational } from "effect";
import {
  largeRequests,
  notVerified,
  quotaReasons,
  severalRequests,
  unsizedWithApart,
} from "health-contract/forecast-view";

import type { BoundaryUsage } from "./boundary-usage.ts";
import type { Refusal } from "./claude-inventory.ts";
import type { Projection } from "./report.ts";
import { weekNeeds, weeklyMinimum } from "./weekly-minimum.ts";
import type { MinimumTemplate } from "./weekly-minimum.ts";
import { supply } from "./window-capacity.ts";
import type { FixedLimits } from "./window-capacity.ts";

export interface ProjectionInput {
  readonly asOf: number | null;
  readonly enrolled: number | null;
  /** New cohorts to add in order. */
  readonly teamSizes: readonly number[];
  readonly reserve: number;
  /** Existing monthly commitments outside the provider accounts below. */
  readonly otherMonthlyUsd: number | null;
  readonly providers: readonly ProjectionProvider[];
}

/** A bound from complete weeks beside an incomplete one. */
export interface BoundRun {
  readonly provider: ProjectionProvider;
  readonly replay: ProjectionReplay;
  /** It ends with the last calendar week, and this week opened well. */
  readonly mayWarn: boolean;
  /** When each of its weeks starts. Two runs can cover the same week. */
  readonly weeks: readonly number[];
}

export interface ProjectionProvider {
  /** Set while a week is missing. The runs prove a minimum, never a count. */
  readonly runs?: readonly BoundRun[] | undefined;
  /** The weeks lack an account. Work that moved from it to the others looks
   * like growth, so only the measured weeks count. */
  readonly partial?: true;
  /** Accounts the latest reading leaves out. Only a bound can carry them. */
  readonly unread?: ReadonlySet<string> | undefined;
  /** What keeps an exact number away, if no request was refused. */
  readonly cause?: "disconnected" | "gap" | "unread";
  /** Accounts without a weekly limit. The plan leaves out their use too. */
  readonly apart?: number;
  /** The team is larger than in any complete week beside them. */
  readonly outgrown?: true;
  /** The order of large requests decides the exact number, so only what the
   * week alone needs is told. */
  readonly largeRequests?: true;
  /** At least three people were enrolled at any time of these weeks. */
  readonly enoughPeople?: true;
  /** The readings show how the periods of every limit begin. */
  readonly periodsKnown?: true;
  readonly minimumTemplate?: MinimumTemplate;
  readonly verifiedEnrollment?: true;
  readonly unavailableReason?: Refusal["reason"];
  readonly provider: string;
  /** Weekly demand is project spend in USD micros, independent of key count. */
  readonly metered?: boolean;
  readonly paid: number;
  readonly healthy: number;
  /** How many take a request now, if some of the healthy ones wait. */
  readonly serving?: number;
  readonly incomparable?: boolean | undefined;
  readonly limits?: FixedLimits | undefined;
  readonly healthyModels?: readonly ReadonlySet<string>[];
  readonly monthlyUsdPerAccount: number | null;
  readonly fixedMonthlyUsd: number | null;
  /** Sharing of the weekly allowance. Older peaks can inherit this scope. */
  readonly sharedCapacity: boolean;
  readonly weeklyLimits?: readonly number[] | undefined;
  readonly weeklyByAccount?: ReadonlyMap<string, readonly number[]> | undefined;
  /** A declared, shared or uniform limit. Unequal slots use weeklyLimits. */
  readonly weeklyCapacityPerAccount: number | null;
  /** Oldest to newest comparable complete-week records. */
  readonly periods: readonly ProjectionWeek[];
  readonly stale: boolean;
  readonly resetsAmbiguous: boolean;
  readonly unknownLimit: boolean;
  readonly blockedWorkUnquantified: boolean;
}

const exactRate = Symbol("exactRate");
export interface ProjectionWeek {
  readonly resetsAmbiguous?: boolean;
  readonly boundaries?: readonly BoundaryUsage[] | undefined;
  readonly [exactRate]?: Rational.Rational;
  readonly complete: boolean;
  /** Healthy accounts at the close of this week. Older inputs may omit it. */
  readonly healthy?: number | undefined;
  readonly weeklyLimits?: readonly number[] | undefined;
  readonly incomparable?: boolean | undefined;
  readonly limits?: FixedLimits | undefined;
  readonly healthyModels?: readonly ReadonlySet<string>[] | undefined;
  readonly enrolled: number;
  readonly personWeeks: number;
  readonly burn: number;
  /** The burn that the readings show, without what is estimated beside them. */
  readonly shownBurn?: number;
  readonly peaks: readonly ProjectionPeak[];
}

interface WindowScope {
  readonly fableWeek?: true;
  readonly crossing?: string | undefined;
  readonly pool?: string | undefined;
  readonly shared?: boolean;
  readonly models?: readonly string[] | undefined;
}

// A shared counter contributes once. An independent counter can draw
// only on accounts that serve one of its models, including idle slots.
const peakAccounts = (
  peak: WindowScope,
  sharedWeekly: boolean,
  inventory: Pick<ProjectionWeek, "healthy" | "healthyModels">
) => {
  if (peak.shared ?? sharedWeekly) {
    return 1;
  }
  const { healthy, healthyModels } = inventory;
  if (healthy === undefined || !Number.isSafeInteger(healthy) || healthy < 0) {
    return;
  }
  const { models } = peak;
  return models && healthyModels
    ? healthyModels.filter((slot) => models.some((model) => slot.has(model)))
        .length
    : healthy;
};

export interface ProjectionPeak extends WindowScope {
  readonly weekly?: boolean;
  readonly cycleEnd?: number;
  /** Stable identifier for the limiting quota window. */
  readonly window: string;
  /** Matching day and hour, or other comparable peak interval. */
  readonly interval: string;
  readonly at: number;
  readonly enrolled: number;
  readonly demand: number;
  readonly capacityPerAccount: number | null;
}

export interface ProjectionReplayRequest {
  readonly provider: string;
  readonly headcount: number;
  readonly accountCount: number;
  readonly reserve: number;
  readonly sharedCapacity: boolean;
  readonly weeklyDemand: number;
  readonly peaks: readonly (WindowScope & {
    readonly window: string;
    readonly interval: string;
    readonly at: number;
    readonly demand: number;
    readonly capacityPerAccount: number;
  })[];
}

export interface ProjectionReplayResult {
  readonly limitingWeek?: "fable";
  /** A larger inventory cannot repair this trial. */
  readonly blocked?: "shared" | "template" | "indivisible" | "five_hours";
  readonly feasible: boolean;
  readonly weeklyGap: number;
  readonly peakGap: number;
  readonly bindingAt: number | null;
}

export type ProjectionReplay = (
  request: ProjectionReplayRequest
) => ProjectionReplayResult;

export interface GrowthAssessment {
  readonly provider: string;
  readonly increasingPeriods: number;
  readonly medianPerPersonIncrease: number | null;
  readonly sustainedGrowth: boolean;
  readonly missedReservePeriods: number;
  readonly breach: boolean;
}

interface Forecast {
  readonly limitingWeek?: "fable";
  readonly trend: ReturnType<typeof growthRate>;
  readonly baseline: number | null;
  readonly demand: number | null;
  readonly peaks: readonly ProjectionReplayRequest["peaks"][number][];
  readonly weeklyGap: number | null;
  readonly peakGap: number | null;
  readonly bindingAt: number | null;
  readonly learningReason: string | null;
}

interface ProviderPlan {
  readonly monitor?: { readonly shortLimit?: "week" | "period" | "past" };
  readonly minimum?: {
    readonly exactNotComputed: true;
    readonly minimumAccounts?: number;
  };
  readonly provider: ProjectionProvider;
  readonly forecast: Forecast;
  readonly quality: "learning" | "ready" | "review";
  readonly reason: string | null;
  readonly required: number | null;
  readonly replay: ProjectionReplayResult | null;
}

interface ProviderPlanningResult {
  readonly plan: ProviderPlan;
  readonly exhausted: boolean;
}

type ProjectionStage = Projection["stages"][number];

// Policy values and plain inputs use their JSON decimals. Aggregated
// usage can also contain fractions of days, debits and team sizes.
const amount = (value: number) =>
  Rational.fromBigDecimal(BigDecimal.fromNumberUnsafe(value));

// Compare integer counts without rounding either side of the threshold.
export const exceedsFailureRate = (
  failures: number,
  requests: number,
  threshold: number
) => {
  const { numerator, denominator } = amount(threshold);
  return BigInt(failures) * denominator > BigInt(requests) * numerator;
};

const exactUsage = Symbol("usage");
type Usage = (
  | { readonly demand: number }
  | { readonly weeklyDemand: number }
  | { readonly burn: number }
) & { readonly [exactUsage]?: Rational.Rational };

// Preserve the numeric fields used by reports and replay callbacks.
// Never serialize the fraction or copy it onto a changed input by spread.
const withUsage = <T extends Usage>(row: T, total: Rational.Rational): T =>
  Object.defineProperty(row, exactUsage, { value: total });

export const usageOf = (row: Usage) => {
  const total = row[exactUsage];
  if (total) {
    return total;
  }
  if ("burn" in row) {
    return amount(row.burn);
  }
  return amount("demand" in row ? row.demand : row.weeklyDemand);
};

const one = amount(1);

// Round only a positive difference, after the comparison. An aggregate
// bound may be fractional even when the selector needs whole units.
export const reserveGap = (
  used: Rational.Rational,
  limit: number,
  accounts: number,
  reserve: number
) => {
  if (
    !Number.isFinite(limit) ||
    !Number.isFinite(accounts) ||
    !Number.isFinite(reserve)
  ) {
    return Number.NaN;
  }
  return afterReserve(
    used,
    Rational.multiply(amount(limit), amount(accounts)),
    reserve
  );
};

const afterReserve = (
  used: Rational.Rational,
  total: Rational.Rational,
  reserve: number
) => {
  const capacity = Rational.multiply(
    total,
    Rational.subtract(one, amount(reserve))
  );
  const gap = Rational.subtract(used, capacity);
  // Keep a positive decision even if its numeric display would underflow.
  return Rational.isPositive(gap)
    ? Rational.toNumberUnsafe(gap) || Number.MIN_VALUE
    : 0;
};

// The last observation of each week supplies its own limits. Forward
// trials start with today's inventory and add only copies of the verified
// template. Peaks and minute replay still enforce model eligibility.
export const weeklyShortfall = (
  used: Rational.Rational,
  provider: ProjectionProvider,
  reserve: number,
  inventory: Pick<ProjectionWeek, "healthy" | "weeklyLimits"> = provider,
  extra = 0,
  template?: readonly number[]
) => {
  const accounts = provider.sharedCapacity ? 1 : inventory.healthy;
  if (
    accounts === undefined ||
    !Number.isSafeInteger(accounts) ||
    accounts < 0 ||
    !Number.isFinite(reserve)
  ) {
    return null;
  }
  if (inventory.weeklyLimits) {
    const current = Rational.sumAll(inventory.weeklyLimits.map(amount));
    const added = Rational.multiply(
      amount(extra),
      Rational.sumAll((template ?? []).map(amount))
    );
    return afterReserve(used, Rational.sum(current, added), reserve);
  }
  const limit = provider.weeklyCapacityPerAccount;
  if (provider.weeklyLimits || !finiteNonNegative(limit)) {
    return null;
  }
  return reserveGap(
    used,
    limit,
    provider.sharedCapacity ? 1 : accounts + extra,
    reserve
  );
};

interface PeakBalance {
  readonly at: number;
  readonly start: number;
  readonly used: Rational.Rational;
  readonly over: boolean;
}

// Between fixed resets an ideal divisible workload spends the earliest
// expiring balance first. Only slots whose reset has passed can restore
// that much spent credit. Minute replay still has to place whole loads.
export const measurePeaks =
  (
    inventory: Pick<ProjectionWeek, "healthy" | "healthyModels" | "limits">,
    sharedWeekly: boolean,
    reserve: number,
    extra = 0,
    template?: FixedLimits,
    spent = new Map<string, PeakBalance>()
  ) =>
  (
    peak: WindowScope & { at: number; demand: number },
    limit: number,
    matches = true
  ) => {
    const accounts = peakAccounts(peak, sharedWeekly, inventory);
    if (accounts === undefined) {
      return { gap: 0, at: peak.at };
    }
    const { pool, at } = peak;
    const count = (peak.shared ?? sharedWeekly) || !matches ? 0 : extra;
    if (pool === undefined) {
      const { crossing } = peak;
      const prior = crossing === undefined ? undefined : spent.get(crossing);
      const used = prior
        ? Rational.sum(prior.used, usageOf(peak))
        : usageOf(peak);
      const gap = reserveGap(used, limit, accounts + count, reserve);
      if (crossing !== undefined) {
        spent.set(crossing, { at, start: at, used, over: gap > 0 });
      }
      return { gap, at, continuing: prior?.over };
    }
    const prior = spent.get(pool);
    const last = prior?.at ?? at;
    const current = supply(inventory.limits, pool, at, last);
    const added = supply(template, pool, at, last);
    const capacity = current.total + added.total * count;
    const renewed = current.renewed + added.renewed * count;
    const usable = Rational.subtract(one, amount(reserve));
    const carried = prior
      ? Rational.max(
          zero,
          Rational.subtract(
            at === last
              ? prior.used
              : Rational.min(
                  prior.used,
                  Rational.multiply(amount(capacity), usable)
                ),
            Rational.multiply(amount(renewed), usable)
          )
        )
      : zero;
    const start = prior && Rational.isPositive(carried) ? prior.start : at;
    const used = Rational.sum(carried, usageOf(peak));
    const gap = reserveGap(used, capacity, 1, reserve);
    spent.set(pool, { at, start, used, over: gap > 0 });
    return { at: start, gap, continuing: prior?.at === at && prior.over };
  };

// Hold whole units once at opening or reset. In particular, 7% of 100
// must leave 93 available even though 0.07 * 100 rounds above seven.
export const reserveUnits = (limit: number, reserve: number) => {
  if (reserve === 0) {
    return 0;
  }
  const { numerator, denominator } = Rational.multiply(
    amount(limit),
    amount(reserve)
  );
  return Number((numerator + denominator - 1n) / denominator);
};

// Store the selector's whole units, each worth 1 / enrolled. Only a
// change of enrollment needs a new fraction. Keep any remainder until
// it can contribute to a later burst or the window resets.
export interface Balance {
  remaining: number;
  enrolled: number;
  remainder?: Rational.Rational | undefined;
}

// Clamp the opening credit per account. Only held demand above these
// credits counts as a new deficit. Keep fractional reserves through ties.
export const openingCredit = (
  limit: number,
  remaining: number,
  reserve: number
) => {
  let credit = Rational.max(
    zero,
    Rational.subtract(
      amount(remaining),
      Rational.multiply(amount(limit), amount(reserve))
    )
  );
  return (demand: Rational.Rational) => {
    const debit = Rational.min(credit, demand);
    credit = Rational.subtract(credit, debit);
    return Rational.subtract(demand, debit);
  };
};

export const uncoveredDemand = (
  peak: ProjectionPeak,
  credits: Iterable<ReturnType<typeof openingCredit>>
) => {
  let demand = usageOf(peak);
  for (const spend of credits) {
    demand = spend(demand);
  }
  return Rational.isPositive(demand)
    ? Rational.toNumberUnsafe(demand) || Number.MIN_VALUE
    : 0;
};

export const scaledBalance = (
  balance: Balance | undefined,
  enrolled: number
) => {
  if (!balance) {
    return 0;
  }
  if (balance.enrolled !== enrolled) {
    const previous = Rational.sum(
      amount(balance.remaining),
      balance.remainder ?? zero
    );
    const scaled = Rational.multiply(
      previous,
      Rational.makeUnsafe(BigInt(enrolled), BigInt(balance.enrolled))
    );
    const whole = Number(scaled.numerator / scaled.denominator);
    if (!Number.isSafeInteger(whole)) {
      return 0;
    }
    balance.enrolled = enrolled;
    balance.remaining = whole;
    balance.remainder = Rational.subtract(scaled, amount(whole));
  }
  return balance.remaining;
};

// Keep weekly usage ratios exact through annualization, including when
// several projects share one budget.
const zero = amount(0);
const months = amount(12);
const annualPerMicro = Rational.makeUnsafe(52n, 1_000_000n);

// Retain the exact shares of a local day or a debit crossing a boundary.
// The ordinary numeric fields stay available to history and replay.
export const weightedTotal = () => {
  let units = 0n;
  let fractions = zero;
  return {
    add(value: number, part: number, whole: number) {
      if (
        part > 0 &&
        whole > 0 &&
        Number.isFinite(value) &&
        Number.isFinite(part) &&
        Number.isFinite(whole)
      ) {
        // Most debits fall entirely inside one week. Accumulate whole
        // units without constructing a fraction for every minute.
        if (part === whole && Number.isSafeInteger(value)) {
          units += BigInt(value);
          return;
        }
        fractions = Rational.sum(
          fractions,
          Rational.multiply(
            amount(value),
            Rational.divideUnsafe(amount(part), amount(whole))
          )
        );
      }
    },
    combine(other: Rational.Rational) {
      fractions = Rational.sum(fractions, other);
    },
    get total() {
      return Rational.sum(Rational.fromBigInt(units), fractions);
    },
  };
};
export type WeightedTotal = ReturnType<typeof weightedTotal>;

export const recordPeak = (
  peaks: Map<string, ProjectionPeak>,
  { capacityPerAccount, ...peak }: Omit<ProjectionPeak, "demand">,
  { total }: WeightedTotal
) => {
  // Keep a partial cycle even if another cycle had higher demand this week.
  const key = peak.crossing ?? peak.window;
  const prior = peaks.get(key);
  if (!prior || Rational.isGreaterThan(total, usageOf(prior))) {
    peaks.set(
      key,
      withUsage(
        { ...peak, demand: Rational.toNumberUnsafe(total), capacityPerAccount },
        total
      )
    );
  }
};

export const withWeeklyRate = (
  week: ProjectionWeek,
  totals: { days: WeightedTotal; burn: WeightedTotal } | undefined
) => {
  const days = totals?.days.total;
  if (week.complete && totals && days && Rational.isPositive(days)) {
    const burn = totals.burn.total;
    withUsage(week, burn);
    const rate = Rational.divideUnsafe(
      Rational.multiply(burn, amount(7)),
      days
    );
    Object.defineProperty(week, exactRate, { value: rate });
  }
  return week;
};

const usd = (value: Rational.Rational) => {
  const n = Rational.toNumberUnsafe(value);
  return Number.isFinite(n) ? n : null;
};
const monthly = (annual: Rational.Rational) =>
  usd(Rational.divideUnsafe(annual, months));

// The monitor compares before report rounding. Keep the exact value local
// to this stage and out of the serialized projection.
const exactAnnual = Symbol("annual");
export const exceedsBudget = (
  stage: ProjectionStage & { readonly [exactAnnual]?: Rational.Rational },
  limit: number
) => {
  const exact = stage[exactAnnual];
  return exact && finiteNonNegative(limit)
    ? Rational.isGreaterThan(exact, amount(limit))
    : stage.annualUsd !== null && stage.annualUsd > limit;
};

const apartIn = ({ apart, cause }: ProjectionProvider) => ({
  ...(apart !== undefined && { apart }),
  ...(cause && { cause }),
});
const servingNow = ({ healthy, serving }: ProjectionProvider) =>
  serving ?? healthy;
// Nobody knows the price of an account that is kept apart.
const priceOf = ({ apart, monthlyUsdPerAccount }: ProjectionProvider) =>
  apart === undefined ? monthlyUsdPerAccount : null;

const projectionStage = (
  plans: readonly ProviderPlan[],
  headcount: number,
  other: number | null,
  prior: ProjectionStage | undefined
): ProjectionStage => {
  let total =
    finiteNonNegative(other) && (!prior || prior.annualUsd !== null)
      ? Rational.multiply(amount(other), months)
      : null;
  let increment: Rational.Rational | null = plans.length ? zero : null;
  const providers = plans.map(
    ({ provider, forecast, quality, reason, required, minimum, monitor }) => {
      const previous =
        prior?.providers.find((item) => item.provider === provider.provider)
          ?.required ?? provider.paid;
      const additional =
        quality === "ready" && required !== null
          ? Math.max(0, required - previous)
          : null;
      let monthlyUsd = null;
      const price = priceOf(provider);
      if (
        finiteNonNegative(additional) &&
        finiteNonNegative(required) &&
        finiteNonNegative(price) &&
        finiteNonNegative(provider.fixedMonthlyUsd) &&
        finiteNonNegative(headcount) &&
        (provider.metered !== true || finiteNonNegative(forecast.demand))
      ) {
        const account = Rational.multiply(amount(price), months);
        const usage =
          provider.metered === true && forecast.trend.projectedRate
            ? Rational.multiply(annualPerMicro, forecast.trend.projectedRate)
            : zero;
        const extra = Rational.sum(
          Rational.multiply(account, amount(additional)),
          Rational.multiply(
            usage,
            amount(headcount - (prior?.headcount ?? headcount))
          )
        );
        monthlyUsd = monthly(extra);
        increment &&= Rational.sum(increment, extra);
        if (total) {
          total = Rational.sumAll([
            total,
            Rational.multiply(amount(provider.fixedMonthlyUsd), months),
            Rational.multiply(account, amount(required)),
            Rational.multiply(usage, amount(headcount)),
          ]);
        }
      } else {
        increment = null;
      }
      return {
        ...minimum,
        ...monitor,
        ...apartIn(provider),
        ...(forecast.limitingWeek && { limitingWeek: forecast.limitingWeek }),
        additional,
        baseline: forecast.baseline,
        bindingAt: forecast.bindingAt,
        demand: forecast.demand,
        healthy: servingNow(provider),
        monthlyUsd,
        paid: provider.paid,
        peakGap: forecast.peakGap,
        provider: provider.provider,
        quality,
        reason,
        required,
        weeklyGap: forecast.weeklyGap,
      };
    }
  );
  const annual = increment && total;
  const stage = {
    annualUsd: annual && usd(annual),
    incrementalMonthlyUsd: increment && monthly(increment),
    monthEndUsd: annual && monthly(annual),
    headcount,
    providers,
  };
  if (annual && stage.annualUsd !== null) {
    Object.defineProperty(stage, exactAnnual, { value: annual });
  }
  return stage;
};

const MAX_ADDITIONAL_ACCOUNTS = 256;

const finiteNonNegative = (value: number | null): value is number =>
  value !== null && Number.isFinite(value) && value >= 0;

const runProjectionReplay = (
  replay: ProjectionReplay,
  provider: string,
  headcount: number,
  accountCount: number,
  reserve: number,
  sharedCapacity: boolean,
  forecast: Forecast
): ProjectionReplayResult => {
  const request = {
    provider,
    headcount,
    accountCount,
    reserve,
    sharedCapacity,
    weeklyDemand: forecast.demand ?? 0,
    peaks: forecast.peaks,
  };
  const rate = forecast.trend.projectedRate;
  return replay(
    rate
      ? withUsage(request, Rational.multiply(rate, amount(headcount)))
      : request
  );
};

const comparable = (period: ProjectionWeek) =>
  period.complete &&
  finiteNonNegative(period.burn) &&
  Number.isFinite(period.personWeeks) &&
  period.personWeeks > 0;

const completedPeriods = (provider: ProjectionProvider) =>
  provider.periods.filter(comparable);

// Keep gaps in position. Four complete weeks separated by a missing week
// cannot establish three consecutive increases. Plain inputs have only the
// supplied decimal totals, while history retains the original fractions.
const growthRate = (
  periods: readonly ProjectionWeek[],
  includeGrowth = true
) => {
  const rates = periods.map((period) =>
    comparable(period)
      ? (period[exactRate] ??
        Rational.divideUnsafe(amount(period.burn), amount(period.personWeeks)))
      : null
  );
  const recent = rates.slice(-4);
  const increases: Rational.Rational[] = [];
  for (const [index, rate] of recent.entries()) {
    const previous = recent[index - 1];
    if (rate && previous && Rational.isGreaterThan(rate, previous)) {
      increases.push(Rational.subtract(rate, previous));
    }
  }
  const median =
    increases.length === 3 ? increases.toSorted(Rational.Order)[1] : undefined;
  const last = recent.at(-1);
  // The same trend feeds pricing and replay. Preserve replay's numeric
  // maximum even when two historical rates tie as exact fractions.
  let projectedRate =
    includeGrowth && last && median ? Rational.sum(last, median) : null;
  let replayRate = projectedRate
    ? Rational.toNumberUnsafe(projectedRate)
    : null;
  for (const [index, rate] of rates.entries()) {
    const period = periods[index];
    if (period && rate) {
      projectedRate = Rational.max(projectedRate ?? zero, rate);
      replayRate = Math.max(replayRate ?? 0, period.burn / period.personWeeks);
    }
  }
  return {
    projectedRate,
    replayRate,
    assessment: {
      increasingPeriods: increases.length,
      medianPerPersonIncrease: median ? Rational.toNumberUnsafe(median) : null,
      sustainedGrowth: median !== undefined,
    },
  };
};

const incomparable = (provider: ProjectionProvider) =>
  provider.incomparable === true ||
  provider.periods.some((period) => period.incomparable === true);

const priced = (provider: ProjectionProvider) =>
  finiteNonNegative(provider.monthlyUsdPerAccount) &&
  finiteNonNegative(provider.fixedMonthlyUsd);

// A subscription's limits never depend on its price. An unknown price only
// withholds the cost. A metered project is sized in spend and needs both.
const usableCosts = (provider: ProjectionProvider) =>
  provider.metered === true
    ? priced(provider)
    : [provider.monthlyUsdPerAccount, provider.fixedMonthlyUsd].every(
        (cost) => cost === null || finiteNonNegative(cost)
      );

export const refusedWork = "Blocked work is not quantified";

/** The heaviest week as the readings show it, without growth or estimates. */
const leastOf = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number
) => {
  const { projectedRate } = growthRate(
    provider.periods.flatMap(({ shownBurn, ...period }) =>
      shownBurn === undefined ? [] : [{ ...period, burn: shownBurn }]
    ),
    false
  );
  return weekNeeds(provider, projectedRate, headcount, reserve);
};

/** Whether the week alone needs more accounts than there are, where the exact
 * number isn't told. */
const weekShort = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number
) =>
  provider.largeRequests === true &&
  // One week says as little here as in the forecast.
  completedPeriods(provider).length > 1 &&
  (leastOf(provider, headcount, reserve) ?? 0) > provider.paid;

const learningReason = (
  provider: ProjectionProvider,
  requirePrice = true
): string | null => {
  if (provider.unavailableReason !== undefined) {
    return provider.unavailableReason;
  }
  const periods = completedPeriods(provider);
  if (
    provider.metered === true &&
    (!provider.sharedCapacity || provider.monthlyUsdPerAccount !== 0)
  ) {
    return provider.sharedCapacity && provider.monthlyUsdPerAccount === null
      ? "Monthly provider costs are incomplete"
      : "Project spend cannot be priced by key count";
  }
  if (incomparable(provider)) {
    return "Quota windows for the same model cannot be compared";
  }
  if (provider.stale) {
    return "Quota readings are stale";
  }
  if (
    periods.length < 2 ||
    provider.periods.some(
      (period) =>
        !period.complete ||
        !Number.isFinite(period.enrolled) ||
        period.enrolled <= 0 ||
        !Number.isFinite(period.personWeeks) ||
        period.personWeeks <= 0 ||
        !finiteNonNegative(period.burn)
    )
  ) {
    return "Fewer than two complete comparable periods are available";
  }
  if (provider.resetsAmbiguous) {
    return "Quota reset boundaries are ambiguous";
  }
  if (
    provider.unknownLimit ||
    (provider.weeklyCapacityPerAccount !== null &&
      !finiteNonNegative(provider.weeklyCapacityPerAccount))
  ) {
    return "A required quota limit is unknown";
  }
  if (
    provider.periods.some((period) =>
      period.peaks.some(
        (peak) =>
          !Number.isFinite(peak.enrolled) ||
          peak.enrolled <= 0 ||
          !finiteNonNegative(peak.capacityPerAccount)
      )
    )
  ) {
    return "A required peak-window limit is unknown";
  }
  if (provider.blockedWorkUnquantified) {
    return refusedWork;
  }
  if (requirePrice && !usableCosts(provider)) {
    return "Monthly provider costs are incomplete";
  }
  return null;
};

// Adding work to an early week can break a run of increases. Only the
// highest measured weekly rate is guaranteed to survive that correction.
export const refusedRate = (provider: ProjectionProvider) => {
  if (
    !provider.blockedWorkUnquantified ||
    (!provider.verifiedEnrollment && !provider.minimumTemplate) ||
    !usableCosts(provider) ||
    provider.healthy !== provider.paid ||
    provider.metered === true ||
    learningReason(provider) !== refusedWork
  ) {
    return null;
  }
  return growthRate(provider.periods, false).projectedRate;
};

const projectedPeaks = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number
): Pick<Forecast, "peaks" | "peakGap" | "bindingAt"> => {
  const periods = completedPeriods(provider);
  const peaks = new Map<string, ProjectionReplayRequest["peaks"][number]>();
  let bindingAt: number | null = null;
  let peakGap = 0;
  const measure = measurePeaks(provider, provider.sharedCapacity, reserve);
  for (const period of periods) {
    for (const peak of period.peaks) {
      if (
        !finiteNonNegative(peak.demand) ||
        !Number.isFinite(peak.enrolled) ||
        peak.enrolled <= 0 ||
        !finiteNonNegative(peak.capacityPerAccount)
      ) {
        continue;
      }
      const shared = peak.shared ?? provider.sharedCapacity;
      // Both halves of a fixed interval that crosses a closed week
      // must reach replay in order. Neither half refills the balance.
      const key = JSON.stringify([
        peak.window,
        peak.interval,
        shared,
        peak.models,
        peak.pool === undefined && peak.crossing === undefined
          ? null
          : peaks.size,
      ]);
      const scaled: ProjectionReplayRequest["peaks"][number] = {
        window: peak.window,
        ...(peak.fableWeek && { fableWeek: true as const }),
        shared,
        models: peak.models,
        pool: peak.pool,
        crossing: peak.crossing,
        interval: peak.interval,
        at: peak.at,
        demand: peak.demand * (headcount / peak.enrolled),
        capacityPerAccount: peak.capacityPerAccount,
      };
      const usage = Rational.multiply(
        usageOf(peak),
        Rational.divideUnsafe(amount(headcount), amount(peak.enrolled))
      );
      withUsage(scaled, usage);
      const previous = peaks.get(key);
      if (
        previous === undefined ||
        Rational.isGreaterThan(usage, usageOf(previous))
      ) {
        peaks.set(key, scaled);
      }
      const { gap, at } = measure(scaled, peak.capacityPerAccount);
      if (gap > peakGap) {
        peakGap = gap;
        bindingAt = at;
      }
    }
  }
  return {
    peaks: [...peaks.values()],
    peakGap: periods.length === 0 ? null : peakGap,
    bindingAt,
  };
};

const forecastFor = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number,
  minimumOnly = false
): Forecast => {
  const periods = completedPeriods(provider);
  const reason = learningReason(provider, !minimumOnly);
  if (provider.unavailableReason !== undefined || incomparable(provider)) {
    return {
      trend: growthRate([]),
      baseline: null,
      demand: null,
      peaks: [],
      weeklyGap: null,
      peakGap: null,
      bindingAt: null,
      learningReason: reason,
    };
  }
  const trend = growthRate(provider.periods, provider.partial !== true);
  if (minimumOnly) {
    return {
      trend,
      learningReason: reason,
      baseline: null,
      demand: null,
      peaks: [],
      weeklyGap: null,
      peakGap: null,
      bindingAt: null,
    };
  }
  let totalBurn = 0;
  let totalPersonWeeks = 0;
  for (const period of periods) {
    totalBurn += period.burn;
    totalPersonWeeks += period.personWeeks;
  }
  const baselineRate =
    periods.length === 0 ? null : totalBurn / totalPersonWeeks;
  const baseline = baselineRate === null ? null : baselineRate * headcount;
  const demand =
    trend.replayRate === null ? null : trend.replayRate * headcount;
  const weeklyGap = trend.projectedRate
    ? weeklyShortfall(
        Rational.multiply(trend.projectedRate, amount(headcount)),
        provider,
        reserve
      )
    : null;
  const projected = projectedPeaks(provider, headcount, reserve);
  return {
    trend,
    baseline,
    demand,
    peaks: projected.peaks,
    weeklyGap,
    peakGap: projected.peakGap,
    bindingAt: projected.bindingAt,
    learningReason: reason,
  };
};

const assessGrowth = (
  provider: ProjectionProvider,
  forecast: Forecast,
  replay: ProjectionReplay,
  reserve: number,
  headcount: number
): GrowthAssessment => {
  const periods = completedPeriods(provider);
  const trend = forecast.trend.assessment;
  // Seed the latest two weeks with earlier usage. A local Monday does
  // not restore an allowance or start a second miss on the same balance.
  const spent = new Map<string, PeakBalance>();
  const misses = periods.map((period) => {
    // An absent close cannot establish an independent miss. A shared
    // balance still has exactly one allowance regardless of inventory.
    const weeklyMiss =
      (weeklyShortfall(usageOf(period), provider, reserve, period) ?? 0) > 0;
    const measure = measurePeaks(
      period,
      provider.sharedCapacity,
      reserve,
      0,
      undefined,
      spent
    );
    let missed = weeklyMiss;
    for (const peak of period.peaks) {
      if (
        finiteNonNegative(peak.capacityPerAccount) &&
        finiteNonNegative(peak.demand)
      ) {
        const result = measure(peak, peak.capacityPerAccount);
        if (result.gap > 0 && result.continuing !== true) {
          missed = true;
        }
      }
    }
    return missed;
  });
  const missedReservePeriods = misses.slice(-2).filter(Boolean).length;
  const check = runProjectionReplay(
    replay,
    provider.provider,
    headcount,
    provider.healthy,
    reserve,
    provider.sharedCapacity,
    forecast
  );
  return {
    provider: provider.provider,
    ...trend,
    missedReservePeriods,
    breach:
      learningReason(provider) === null &&
      provider.healthy === provider.paid &&
      (weekShort(provider, headcount, reserve) ||
        missedReservePeriods === 2 ||
        (trend.sustainedGrowth && !check.feasible)),
  };
};

const initialForecast = (
  forecast: Forecast,
  initial: ProjectionReplayResult
): Forecast => ({
  ...forecast,
  ...(initial.limitingWeek && { limitingWeek: initial.limitingWeek }),
  weeklyGap: initial.weeklyGap,
  peakGap: initial.peakGap,
  bindingAt: initial.bindingAt,
});

// One load over what the reserve leaves of five hours fits nowhere, but several
// requests may have made it.
const unplaced = ({ blocked }: ProjectionReplayResult) =>
  blocked === "five_hours" ? severalRequests : notVerified;

const makeProviderPlan = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number,
  prior: number,
  remainingAccounts: number,
  replay: ProjectionReplay,
  minimumOnly = false
): ProviderPlanningResult => {
  const forecast = forecastFor(provider, headcount, reserve, minimumOnly);
  if (!Number.isFinite(reserve) || reserve < 0 || reserve >= 1) {
    return {
      plan: {
        provider,
        forecast,
        quality: "learning",
        reason: "The capacity reserve is invalid",
        required: null,
        replay: null,
      },
      exhausted: false,
    };
  }
  if (forecast.learningReason !== null) {
    return {
      plan: {
        provider,
        forecast,
        quality: "learning",
        reason: forecast.learningReason,
        required: null,
        replay: null,
      },
      exhausted: false,
    };
  }
  if (provider.healthy < provider.paid) {
    return {
      plan: {
        provider,
        forecast,
        quality: "review",
        reason: "Restore disconnected accounts before sizing more capacity",
        required: null,
        replay: null,
      },
      exhausted: false,
    };
  }
  if (minimumOnly) {
    return {
      plan: {
        provider,
        forecast,
        quality: "review",
        reason: null,
        required: null,
        replay: null,
      },
      exhausted: false,
    };
  }
  const initial = runProjectionReplay(
    replay,
    provider.provider,
    headcount,
    prior,
    reserve,
    provider.sharedCapacity,
    forecast
  );
  let accountCount = prior;
  let result = initial;
  // A shared week can coexist with independent shorter limits. Only a
  // verified subscription template can add capacity to those limits.
  const sharedOnly =
    provider.sharedCapacity &&
    (provider.metered === true ||
      initial.weeklyGap > 0 ||
      !forecast.peaks.some((peak) => peak.shared === false));
  if (!initial.feasible && !sharedOnly) {
    for (
      let attempt = 0;
      attempt < remainingAccounts && !result.blocked;
      attempt += 1
    ) {
      accountCount += 1;
      result = runProjectionReplay(
        replay,
        provider.provider,
        headcount,
        accountCount,
        reserve,
        provider.sharedCapacity,
        forecast
      );
      if (result.feasible) {
        break;
      }
    }
  }
  if (!result.feasible) {
    return {
      plan: {
        provider,
        forecast: initialForecast(forecast, initial),
        quality: "review",
        reason:
          sharedOnly || result.blocked === "shared"
            ? "Shared quota needs a limit review"
            : unplaced(result),
        required: null,
        replay: result,
      },
      exhausted: !sharedOnly && !result.blocked,
    };
  }
  return {
    plan: {
      provider,
      forecast: initialForecast(forecast, initial),
      quality: "ready",
      reason: null,
      required: accountCount,
      replay: result,
    },
    exhausted: false,
  };
};

/** Only what the week alone needs. The accounts are not placed for it. */
const leastPlan = (
  provider: ProjectionProvider,
  enrolled: number,
  headcount: number,
  reserve: number,
  named: boolean
): ProviderPlan => {
  const { plan } = makeProviderPlan(
    provider,
    headcount,
    reserve,
    provider.paid,
    0,
    // Nothing is placed for a minimum.
    () => ({ bindingAt: null, feasible: false, peakGap: 0, weeklyGap: 0 }),
    true
  );
  const refused = plan.reason === refusedWork;
  const counted = plan.quality === "review" && plan.reason === null;
  // The use of one or two people stays with them, also after the team has grown.
  // Refused work can only have needed more.
  const minimumAccounts =
    (counted || refused) && enrolled >= 3 && provider.enoughPeople
      ? leastOf(provider, headcount, reserve)
      : undefined;
  if (refused && named && minimumAccounts !== undefined) {
    return {
      ...plan,
      quality: "review",
      minimum: { exactNotComputed: true, minimumAccounts },
    };
  }
  if (!counted) {
    // Without a count the monitor can still warn about the week.
    return named ? plan : { ...plan, monitor: { shortLimit: "week" } };
  }
  return {
    ...plan,
    reason: largeRequests,
    ...(named && {
      minimum: {
        exactNotComputed: true as const,
        ...(minimumAccounts !== undefined && { minimumAccounts }),
      },
    }),
  };
};

/** Whether the accounts paid for hold today's use with this share kept back.
 * Nothing if the use can't be counted now. */
export const currentTrial = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number,
  replay: ProjectionReplay
) => {
  const { reason } = leastPlan(provider, headcount, headcount, reserve, false);
  if (reason !== largeRequests) {
    return;
  }
  const forecast = forecastFor(provider, headcount, reserve);
  return (held: number) =>
    runProjectionReplay(
      replay,
      provider.provider,
      headcount,
      provider.paid,
      held,
      provider.sharedCapacity,
      forecast
    );
};

// Keep the same exact usage fractions, account template and routing checks
// as the first forecast stage. Vary only the share held back in each limit.
export const currentCapacity = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number,
  replay: ProjectionReplay
) => {
  const size = (held: number) =>
    makeProviderPlan(
      provider,
      headcount,
      held,
      provider.paid,
      MAX_ADDITIONAL_ACCOUNTS,
      replay
    ).plan;
  const plan = size(reserve);
  if (plan.required === null) {
    return plan.reason === severalRequests
      ? { reason: severalRequests }
      : undefined;
  }
  const additional = plan.required - provider.paid;
  const withoutReserve = reserve === 0 ? plan : size(0);
  if (withoutReserve.required === null) {
    return;
  }
  return {
    additional,
    additionalAtZero: withoutReserve.required - provider.paid,
    test: (held: number) =>
      runProjectionReplay(
        replay,
        provider.provider,
        headcount,
        provider.paid,
        held,
        provider.sharedCapacity,
        plan.forecast
      ),
  };
};

const withMinimum = (
  plan: ProviderPlan,
  enrolled: number,
  headcount: number,
  reserve: number,
  mode: "only" | "exhausted" | undefined,
  exhausted: boolean
): ProviderPlan => {
  if (!mode) {
    return plan;
  }
  const refused = plan.reason === refusedWork;
  // The week needs its accounts however many requests made that use.
  const unclear = plan.reason === severalRequests;
  if (!refused && !unclear && mode !== "only" && !exhausted) {
    return plan;
  }
  const measured = unclear
    ? growthRate(plan.provider.periods, false)
    : plan.forecast.trend;
  const rate = refused ? refusedRate(plan.provider) : measured.projectedRate;
  const eligible =
    refused ||
    (plan.quality === "review" && plan.forecast.learningReason === null);
  const minimumAccounts =
    eligible && enrolled >= 3
      ? weeklyMinimum(plan.provider, rate, headcount, reserve)
      : undefined;
  if (
    (refused || unclear) &&
    minimumAccounts === undefined &&
    mode !== "only"
  ) {
    return plan;
  }
  return {
    ...plan,
    quality: minimumAccounts === undefined ? plan.quality : "review",
    minimum: {
      exactNotComputed: true,
      ...(minimumAccounts !== undefined && { minimumAccounts }),
    },
  };
};

// One run asks for more accounts than are paid for, or it proves only that
// its use needs one. The paid count itself is never a minimum.
const provenAccounts = (
  { provider, replay }: BoundRun,
  headcount: number,
  reserve: number,
  minimumOnly: boolean
) => {
  if (provider.largeRequests) {
    return leastPlan(provider, headcount, headcount, reserve, true).minimum
      ?.minimumAccounts;
  }
  const { plan } = makeProviderPlan(
    provider,
    headcount,
    reserve,
    provider.paid,
    MAX_ADDITIONAL_ACCOUNTS,
    replay,
    minimumOnly
  );
  if (plan.required !== null && plan.required > provider.paid) {
    return plan.required;
  }
  const { learningReason: reason, trend } = plan.forecast;
  if (reason !== null && reason !== refusedWork) {
    return;
  }
  const rate = reason === null ? trend.projectedRate : refusedRate(provider);
  return weeklyMinimum(provider, rate, headcount, reserve);
};

// Name the limit a warning is about. A refused request leaves only the
// weekly minimum to warn about, and that has its own words.
const shortLimit = (
  runs: readonly BoundRun[],
  headcount: number,
  reserve: number
) => {
  const run = runs.find((item) => item.mayWarn);
  if (!run || run.provider.blockedWorkUnquantified) {
    return {};
  }
  const { weeklyGap, peakGap } = runProjectionReplay(
    run.replay,
    run.provider.provider,
    headcount,
    run.provider.healthy,
    reserve,
    run.provider.sharedCapacity,
    forecastFor(run.provider, headcount, reserve)
  );
  if (weeklyGap > 0) {
    return { shortLimit: "week" as const };
  }
  return { shortLimit: peakGap > 0 ? ("period" as const) : ("past" as const) };
};

const boundPlan = (
  provider: ProjectionProvider,
  runs: readonly BoundRun[],
  headcount: number,
  reserve: number,
  mode: "only" | "exhausted" | undefined
): ProviderPlan => {
  const counts = mode
    ? runs.flatMap(
        (run) => provenAccounts(run, headcount, reserve, mode === "only") ?? []
      )
    : [];
  const minimumAccounts = counts.length ? Math.max(...counts) : undefined;
  return {
    provider,
    forecast: forecastFor({ ...provider, periods: [] }, headcount, reserve),
    quality: minimumAccounts === undefined ? "learning" : "review",
    reason: refusedWork,
    required: null,
    replay: null,
    // The monitor asks without a mode. Nothing publishes this field.
    ...(!mode && { monitor: shortLimit(runs, headcount, reserve) }),
    ...((mode === "only" || minimumAccounts !== undefined) && {
      minimum: {
        exactNotComputed: true as const,
        ...(minimumAccounts !== undefined && { minimumAccounts }),
      },
    }),
  };
};

/**
 * Converts complete aggregate weeks into an enrollment-adjusted expansion plan.
 * Only a successful replay supplies a required account count.
 */
export const projectCapacity = (
  input: ProjectionInput,
  replay: ProjectionReplay,
  minimumMode?: "only" | "exhausted"
): Projection => {
  const additionsUsed = new Map<string, number>();
  const priorRequirement = new Map<string, number>();
  const rows: Projection["stages"][number][] = [];
  const cohorts = [0, ...input.teamSizes];
  let headcount = input.enrolled ?? 0;

  for (const [stageIndex, addition] of cohorts.entries()) {
    if (stageIndex > 0) {
      headcount += addition;
    }
    const plans: ProviderPlan[] = [];
    for (const provider of input.providers) {
      const prior = priorRequirement.get(provider.provider) ?? provider.paid;
      const used = additionsUsed.get(provider.provider) ?? 0;
      if (input.enrolled === null) {
        const forecast = forecastFor(provider, headcount, input.reserve);
        plans.push({
          provider,
          forecast,
          quality: "learning",
          reason: "Current enrollment is unavailable",
          required: null,
          replay: null,
        });
        continue;
      }
      if (
        provider.apart !== undefined &&
        (stageIndex > 0 || provider.outgrown === true)
      ) {
        // Their work is missing from the use per person.
        plans.push({
          provider,
          forecast: forecastFor(
            { ...provider, periods: [] },
            headcount,
            input.reserve
          ),
          quality: "review",
          reason:
            provider.outgrown === true ? quotaReasons.grown : unsizedWithApart,
          required: null,
          replay: null,
          ...(minimumMode === "only" && {
            minimum: { exactNotComputed: true },
          }),
        });
        continue;
      }
      if (provider.runs) {
        plans.push(
          boundPlan(
            provider,
            provider.runs,
            headcount,
            input.reserve,
            minimumMode
          )
        );
        continue;
      }
      if (provider.largeRequests) {
        plans.push(
          leastPlan(
            provider,
            input.enrolled,
            headcount,
            input.reserve,
            minimumMode !== undefined
          )
        );
        continue;
      }
      const planned = makeProviderPlan(
        provider,
        headcount,
        input.reserve,
        prior,
        Math.max(0, MAX_ADDITIONAL_ACCOUNTS - used),
        replay,
        minimumMode === "only"
      );
      const { plan } = planned;
      if (planned.exhausted) {
        additionsUsed.set(provider.provider, MAX_ADDITIONAL_ACCOUNTS);
      }
      if (plan.required !== null) {
        const delta = Math.max(0, plan.required - provider.paid);
        additionsUsed.set(provider.provider, Math.max(used, delta));
        priorRequirement.set(provider.provider, plan.required);
      }
      // A blocked replay can have the same reason text as exhaustion.
      // Later stages can inherit an empty budget without reaching the cap.
      const exhaustedHere = planned.exhausted && prior === provider.paid + used;
      plans.push(
        withMinimum(
          plan,
          input.enrolled,
          headcount,
          input.reserve,
          minimumMode,
          exhaustedHere
        )
      );
    }

    rows.push(
      projectionStage(plans, headcount, input.otherMonthlyUsd, rows.at(-1))
    );
  }

  return {
    asOf: input.asOf,
    enrolled: input.enrolled,
    stages: rows,
  };
};

/** Flags a provider after two reserve misses or sustained growth that fails replay. */
export const growthBreach = (
  input: ProjectionInput,
  providerId: string,
  replay: ProjectionReplay
): GrowthAssessment | null => {
  const provider = input.providers.find(
    (candidate) => candidate.provider === providerId
  );
  if (provider === undefined || input.enrolled === null) {
    return null;
  }
  if (
    !(Number.isFinite(input.reserve) && input.reserve >= 0 && input.reserve < 1)
  ) {
    return {
      provider: provider.provider,
      increasingPeriods: 0,
      medianPerPersonIncrease: null,
      sustainedGrowth: false,
      missedReservePeriods: 0,
      breach: false,
    };
  }
  if (provider.runs) {
    // Two busy weeks before a stop say nothing about the weeks after it.
    const run = provider.runs.find((item) => item.mayWarn);
    return run
      ? growthBreach(
          { ...input, providers: [run.provider] },
          providerId,
          run.replay
        )
      : null;
  }
  if (learningReason(provider) !== null || provider.healthy < provider.paid) {
    const trend = growthRate(provider.periods).assessment;
    return {
      provider: provider.provider,
      ...trend,
      missedReservePeriods: 0,
      breach:
        (provider.healthy === provider.paid &&
          weekShort(provider, input.enrolled, input.reserve)) ||
        (weeklyMinimum(
          provider,
          refusedRate(provider),
          input.enrolled,
          input.reserve
        ) ?? 0) > provider.paid,
    };
  }
  return assessGrowth(
    provider,
    forecastFor(provider, input.enrolled, input.reserve),
    replay,
    input.reserve,
    input.enrolled
  );
};
