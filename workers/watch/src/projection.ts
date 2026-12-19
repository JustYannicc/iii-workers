import { BigDecimal, Rational } from "effect";

import type { Projection } from "./report.ts";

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

export interface ProjectionProvider {
  readonly provider: string;
  /** Weekly demand is project spend in USD micros, independent of key count. */
  readonly metered?: boolean;
  readonly paid: number;
  readonly healthy: number;
  readonly monthlyUsdPerAccount: number | null;
  readonly fixedMonthlyUsd: number | null;
  /** When true, the capacity figures describe one shared provider quota. */
  readonly sharedCapacity: boolean;
  /** Null means no weekly quota applies. unknownLimit signals an unknown bound. */
  readonly weeklyCapacityPerAccount: number | null;
  /** Oldest to newest comparable complete-week records. */
  readonly periods: readonly ProjectionWeek[];
  readonly stale: boolean;
  readonly resetsAmbiguous: boolean;
  readonly unknownLimit: boolean;
  readonly blockedWorkUnquantified: boolean;
}

const costRate = Symbol("costRate");
export interface ProjectionWeek {
  readonly [costRate]?: Rational.Rational;
  readonly complete: boolean;
  /** Healthy accounts at the close of this week. Older inputs may omit it. */
  readonly healthy?: number | undefined;
  readonly enrolled: number;
  readonly personWeeks: number;
  readonly burn: number;
  readonly peaks: readonly ProjectionPeak[];
}

export interface ProjectionPeak {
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
  readonly peaks: readonly {
    readonly window: string;
    readonly interval: string;
    readonly at: number;
    readonly demand: number;
    readonly capacityPerAccount: number;
  }[];
}

export interface ProjectionReplayResult {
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
  readonly baseline: number | null;
  readonly demand: number | null;
  readonly peaks: readonly ProjectionReplayRequest["peaks"][number][];
  readonly weeklyGap: number | null;
  readonly peakGap: number | null;
  readonly bindingAt: number | null;
  readonly learningReason: string | null;
}

interface ProviderPlan {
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

// Read policy numbers as written in JSON. Keep weekly usage ratios exact
// through annualization, including when several projects share one budget.
const amount = (value: number) =>
  Rational.fromBigDecimal(BigDecimal.fromNumberUnsafe(value));
const zero = amount(0);
const months = amount(12);
const annualPerMicro = Rational.makeUnsafe(52n, 1_000_000n);

// Preserve partial local days and debits crossing a week boundary for
// pricing alone. Capacity replay and reported history keep their own units.
export const weightedCostTotal = () => {
  let total = zero;
  return {
    add(value: number, part: number, whole: number) {
      if (
        part > 0 &&
        whole > 0 &&
        Number.isFinite(value) &&
        Number.isFinite(part) &&
        Number.isFinite(whole)
      ) {
        total = Rational.sum(
          total,
          Rational.multiply(
            amount(value),
            Rational.divideUnsafe(amount(part), amount(whole))
          )
        );
      }
    },
    get total() {
      return total;
    },
  };
};
export type CostTotal = ReturnType<typeof weightedCostTotal>;

export const priceWeek = (
  week: ProjectionWeek,
  cost: { days: CostTotal; micros: CostTotal } | undefined
) => {
  if (week.complete && cost && Rational.isPositive(cost.days.total)) {
    const rate = Rational.divideUnsafe(
      Rational.multiply(cost.micros.total, amount(7)),
      cost.days.total
    );
    Object.defineProperty(week, costRate, { value: rate });
  }
  return week;
};

const usd = (value: Rational.Rational) => {
  const n = Rational.toNumberUnsafe(value);
  return Number.isFinite(n) ? n : null;
};
const monthly = (annual: Rational.Rational) =>
  usd(Rational.divideUnsafe(annual, months));

// Price the same peak rate and sustained-growth increment as the forecast.
// Reusing rounded demand would turn e.g. 7 / 25 * 25 into a budget overage.
const usageRate = (provider: ProjectionProvider) => {
  if (provider.metered !== true) {
    return zero;
  }
  const rates = provider.periods.map(
    (p) =>
      p[costRate] ??
      Rational.divideUnsafe(amount(p.burn), amount(p.personWeeks))
  );
  let peak = zero;
  for (const rate of rates) {
    peak = Rational.max(peak, rate);
  }
  const recent = rates.slice(-4);
  const last = recent.at(-1);
  // Follow the forecast's growth decision even when the exact rates tie.
  // Reclassifying the trend here could price a different demand.
  if (!last || !growthRate(provider.periods).sustainedGrowth) {
    return peak;
  }
  const increases = recent
    .slice(1)
    .map((rate, i) => Rational.subtract(rate, recent[i] ?? zero));
  const [, middle] = increases.toSorted(Rational.Order);
  return middle ? Rational.max(peak, Rational.sum(last, middle)) : peak;
};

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
    ({ provider, forecast, quality, reason, required }) => {
      const previous =
        prior?.providers.find((item) => item.provider === provider.provider)
          ?.required ?? provider.paid;
      const additional =
        quality === "ready" && required !== null
          ? Math.max(0, required - previous)
          : null;
      let monthlyUsd = null;
      if (
        finiteNonNegative(additional) &&
        finiteNonNegative(required) &&
        finiteNonNegative(provider.monthlyUsdPerAccount) &&
        finiteNonNegative(provider.fixedMonthlyUsd) &&
        finiteNonNegative(headcount) &&
        (provider.metered !== true || finiteNonNegative(forecast.demand))
      ) {
        const account = Rational.multiply(
          amount(provider.monthlyUsdPerAccount),
          months
        );
        const usage = Rational.multiply(annualPerMicro, usageRate(provider));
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
        additional,
        baseline: forecast.baseline,
        bindingAt: forecast.bindingAt,
        demand: forecast.demand,
        healthy: provider.healthy,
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
  weeklyDemand: number,
  sharedCapacity: boolean,
  peaks: ProjectionReplayRequest["peaks"]
): ProjectionReplayResult =>
  replay({
    provider,
    headcount,
    accountCount,
    reserve,
    sharedCapacity,
    weeklyDemand,
    peaks,
  });

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) {
    return null;
  }
  const ordered = values.toSorted((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  const lower = ordered[middle - 1];
  const upper = ordered[middle];
  if (ordered.length % 2 === 1) {
    return upper ?? null;
  }
  if (lower === undefined || upper === undefined) {
    return null;
  }
  return (lower + upper) / 2;
};

const completedPeriods = (provider: ProjectionProvider) =>
  provider.periods.filter(
    (period) =>
      period.complete &&
      finiteNonNegative(period.burn) &&
      Number.isFinite(period.personWeeks) &&
      period.personWeeks > 0
  );

const growthRate = (periods: readonly ProjectionWeek[]) => {
  const rates = periods.map((period) => period.burn / period.personWeeks);
  const recent = rates.slice(-4);
  const increases = recent
    .slice(1)
    .map((rate, index) => rate - (recent[index] ?? rate));
  const sustainedGrowth =
    recent.length === 4 &&
    increases.length === 3 &&
    increases.every((increase) => increase > 0);
  const increase = sustainedGrowth ? median(increases) : null;
  const last = rates.at(-1);
  const ordinaryRate =
    periods.length === 0
      ? null
      : Math.max(...periods.map((period) => period.burn / period.personWeeks));
  return {
    increases,
    increase,
    ordinaryRate,
    projectedRate:
      ordinaryRate === null || last === undefined
        ? null
        : Math.max(ordinaryRate, last + (increase ?? 0)),
    sustainedGrowth,
  };
};

const learningReason = (provider: ProjectionProvider): string | null => {
  const periods = completedPeriods(provider);
  if (
    provider.metered === true &&
    (!provider.sharedCapacity || provider.monthlyUsdPerAccount !== 0)
  ) {
    return "Project spend cannot be priced by key count";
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
    return "Blocked work is not quantified";
  }
  if (
    !finiteNonNegative(provider.monthlyUsdPerAccount) ||
    !finiteNonNegative(provider.fixedMonthlyUsd)
  ) {
    return "Monthly provider costs are incomplete";
  }
  return null;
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
  for (const period of periods) {
    for (const peak of period.peaks) {
      if (
        !finiteNonNegative(peak.demand) ||
        !finiteNonNegative(peak.capacityPerAccount)
      ) {
        continue;
      }
      const key = `${peak.window}\u0000${peak.interval}`;
      const scaled: ProjectionReplayRequest["peaks"][number] = {
        window: peak.window,
        interval: peak.interval,
        at: peak.at,
        demand: peak.demand * (headcount / peak.enrolled),
        capacityPerAccount: peak.capacityPerAccount,
      };
      const previous = peaks.get(key);
      if (previous === undefined || scaled.demand > previous.demand) {
        peaks.set(key, scaled);
      }
      const gap = Math.max(
        0,
        peak.demand * (headcount / peak.enrolled) -
          peak.capacityPerAccount *
            (provider.sharedCapacity ? 1 : provider.healthy) *
            (1 - reserve)
      );
      if (gap > peakGap) {
        peakGap = gap;
        bindingAt = peak.at;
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
  reserve: number
): Forecast => {
  const periods = completedPeriods(provider);
  const reason = learningReason(provider);
  const rates = growthRate(periods);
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
    rates.projectedRate === null ? null : rates.projectedRate * headcount;
  const weeklyCapacity =
    provider.weeklyCapacityPerAccount === null
      ? null
      : provider.weeklyCapacityPerAccount *
        (provider.sharedCapacity ? 1 : provider.healthy) *
        (1 - reserve);
  const totalWeeklyDemand = demand ?? baseline;
  const weeklyGap =
    totalWeeklyDemand === null || weeklyCapacity === null
      ? null
      : Math.max(0, totalWeeklyDemand - weeklyCapacity);
  const projected = projectedPeaks(provider, headcount, reserve);
  return {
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
  const trend = growthRate(periods);
  const missedReservePeriods = periods.slice(-2).filter((period) => {
    const availableAccounts = provider.sharedCapacity ? 1 : period.healthy;
    // Today's inventory cannot establish a historical reserve miss.
    if (
      availableAccounts === undefined ||
      !Number.isSafeInteger(availableAccounts) ||
      availableAccounts < 0
    ) {
      return false;
    }
    const weeklyMiss =
      finiteNonNegative(provider.weeklyCapacityPerAccount) &&
      period.burn >
        provider.weeklyCapacityPerAccount * availableAccounts * (1 - reserve);
    const peakMiss = period.peaks.some(
      (peak) =>
        finiteNonNegative(peak.capacityPerAccount) &&
        finiteNonNegative(peak.demand) &&
        peak.demand >
          peak.capacityPerAccount * availableAccounts * (1 - reserve)
    );
    return weeklyMiss || peakMiss;
  }).length;
  const check = runProjectionReplay(
    replay,
    provider.provider,
    headcount,
    provider.healthy,
    reserve,
    forecast.demand ?? 0,
    provider.sharedCapacity,
    forecast.peaks
  );
  return {
    provider: provider.provider,
    increasingPeriods: trend.increases.filter((increase) => increase > 0)
      .length,
    medianPerPersonIncrease: trend.increase,
    sustainedGrowth: trend.sustainedGrowth,
    missedReservePeriods,
    breach:
      learningReason(provider) === null &&
      provider.healthy === provider.paid &&
      (missedReservePeriods === 2 ||
        (trend.sustainedGrowth && !check.feasible)),
  };
};

const makeProviderPlan = (
  provider: ProjectionProvider,
  headcount: number,
  reserve: number,
  prior: number,
  remainingAccounts: number,
  replay: ProjectionReplay
): ProviderPlanningResult => {
  const forecast = forecastFor(provider, headcount, reserve);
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
  if (provider.sharedCapacity) {
    const check = runProjectionReplay(
      replay,
      provider.provider,
      headcount,
      prior,
      reserve,
      forecast.demand ?? 0,
      provider.sharedCapacity,
      forecast.peaks
    );
    return {
      plan: {
        provider,
        forecast: {
          ...forecast,
          weeklyGap: check.weeklyGap,
          peakGap: check.peakGap,
          bindingAt: check.bindingAt,
        },
        quality: check.feasible ? "ready" : "review",
        reason: check.feasible ? null : "Shared quota needs a limit review",
        required: check.feasible ? prior : null,
        replay: check,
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
    forecast.demand ?? 0,
    provider.sharedCapacity,
    forecast.peaks
  );
  let accountCount = prior;
  let result = initial;
  if (!initial.feasible) {
    for (let attempt = 0; attempt < remainingAccounts; attempt += 1) {
      accountCount += 1;
      result = runProjectionReplay(
        replay,
        provider.provider,
        headcount,
        accountCount,
        reserve,
        forecast.demand ?? 0,
        provider.sharedCapacity,
        forecast.peaks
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
        forecast: {
          ...forecast,
          weeklyGap: initial.weeklyGap,
          peakGap: initial.peakGap,
          bindingAt: initial.bindingAt,
        },
        quality: "review",
        reason:
          "No feasible account count was verified within the replay bound",
        required: null,
        replay: result,
      },
      exhausted: true,
    };
  }
  return {
    plan: {
      provider,
      forecast: {
        ...forecast,
        weeklyGap: initial.weeklyGap,
        peakGap: initial.peakGap,
        bindingAt: initial.bindingAt,
      },
      quality: "ready",
      reason: null,
      required: accountCount,
      replay: result,
    },
    exhausted: false,
  };
};

/**
 * Converts complete aggregate weeks into an enrollment-adjusted expansion plan.
 * A replay is required before the function reports an account count.
 */
export const projectCapacity = (
  input: ProjectionInput,
  replay: ProjectionReplay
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
      const planned = makeProviderPlan(
        provider,
        headcount,
        input.reserve,
        prior,
        Math.max(0, MAX_ADDITIONAL_ACCOUNTS - used),
        replay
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
      plans.push(plan);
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
  if (learningReason(provider) !== null || provider.healthy < provider.paid) {
    const trend = growthRate(completedPeriods(provider));
    return {
      provider: provider.provider,
      increasingPeriods: trend.increases.filter((increase) => increase > 0)
        .length,
      medianPerPersonIncrease: trend.increase,
      sustainedGrowth: trend.sustainedGrowth,
      missedReservePeriods: 0,
      breach: false,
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
