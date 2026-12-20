// Internal offline comparison. No prices, projected weeks or delivery path.
import { quotaSeries } from "./calibration.ts";
import { addLocalDays, aggregateHistory, weekStart } from "./history.ts";
import type { EpochRange, HistoricalPeriod } from "./history.ts";
import type { Evidence } from "./planning.ts";
import type { Reading, RouteReading } from "./readings.ts";

const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;

interface Allowance {
  readonly account: string;
  readonly bucket: string;
  readonly limit: number;
}

// Supplied independently for the entire pair. The observations alone cannot
// establish that all paid accounts or the same allowance basis were present.
interface Basis extends EpochRange {
  readonly provider: string;
  readonly unit: "tokens" | "requests" | "basis_points";
  readonly accounts: readonly Allowance[];
}

const midpoint = (source: Evidence, { from, to }: Basis) => {
  const { zone, weekStartsOn } = source.policy;
  if (
    !Number.isSafeInteger(source.now) ||
    !Number.isSafeInteger(from) ||
    !Number.isSafeInteger(to) ||
    to > source.now
  ) {
    return;
  }
  if (
    weekStart(from, zone, weekStartsOn) !== from ||
    addLocalDays(from, 14, zone) !== to
  ) {
    return;
  }
  return addLocalDays(from, 7, zone);
};

// Only a single independent weekly balance per account can supply the
// numerator. A short limit may record the same consumption a second time.
const weeklyBalance = (
  route: RouteReading,
  at: number,
  basis: Basis,
  expected: Allowance
) => {
  const windows = route.windows.filter(
    (w) => w.periodMs !== null && w.periodMs >= 6 * day
  );
  const [w] = windows;
  if (
    !w ||
    windows.length !== 1 ||
    w.cadence !== "fixed" ||
    w.periodMs !== week ||
    w.observedAt !== at ||
    w.unit !== basis.unit ||
    w.bucket !== expected.bucket ||
    w.limit !== expected.limit ||
    !Number.isSafeInteger(w.remaining) ||
    w.remaining < 0 ||
    w.resetAt === null ||
    !Number.isSafeInteger(w.resetAt) ||
    w.resetAt % minute !== 0 ||
    w.resetAt <= at ||
    w.resetAt > at + week
  ) {
    return;
  }
  return { remaining: w.remaining, reset: w.resetAt };
};

interface Balance {
  readonly remaining: number;
  readonly reset: number;
}

// Reconcile the observed draw with each aggregate. Never fill a missing
// aggregate from this check. A refill at the cutoff opens the next week.
const verifiedDraw = (
  before: Balance | undefined,
  after: Balance,
  at: number,
  limit: number,
  boundary: boolean
) => {
  if (!before) {
    // A partial opening at a reset needs the preceding cycle as evidence.
    return after.reset === at + week && after.remaining !== limit
      ? undefined
      : 0;
  }
  if (before.reset === at) {
    return after.reset === at + week ? limit - after.remaining : undefined;
  }
  if (
    before.reset !== after.reset ||
    after.remaining > before.remaining ||
    (boundary && after.remaining !== before.remaining)
  ) {
    return;
  }
  return before.remaining - after.remaining;
};

const controls = (history: readonly Reading[], basis: Basis, split: number) => {
  const accounts = new Map(basis.accounts.map((item) => [item.account, item]));
  if (
    accounts.size === 0 ||
    accounts.size !== basis.accounts.length ||
    basis.accounts.some(
      (item) =>
        !item.account.trim() ||
        !item.bucket.trim() ||
        !Number.isSafeInteger(item.limit) ||
        item.limit <= 0
    )
  ) {
    return;
  }
  const last = new Map<string, Balance>();
  const totals = { previous: 0, current: 0 };
  for (const { at, routes } of history) {
    const seen = new Set<string>();
    for (const route of routes) {
      const expected = accounts.get(route.account);
      if (
        !expected ||
        seen.has(route.account) ||
        route.unavailable === true ||
        route.observedAt !== at
      ) {
        return;
      }
      const balance = weeklyBalance(route, at, basis, expected);
      if (!balance) {
        return;
      }
      const draw = verifiedDraw(
        last.get(route.account),
        balance,
        at,
        expected.limit,
        at === basis.from || at === split || at === basis.to
      );
      if (draw === undefined) {
        return;
      }
      if (at >= basis.from && at < basis.to) {
        totals[at < split ? "previous" : "current"] += draw;
      }
      seen.add(route.account);
      last.set(route.account, balance);
    }
    if (seen.size !== accounts.size) {
      return;
    }
  }
  return totals;
};

const observed = (weekRow: HistoricalPeriod | undefined, provider: string) => {
  const period = weekRow?.providers[provider];
  if (
    weekRow?.complete !== true ||
    period?.complete !== true ||
    period.resetsAmbiguous ||
    period.unknownLimit ||
    period.blockedWorkUnquantified ||
    !Number.isSafeInteger(period.burn) ||
    period.burn < 0 ||
    !Number.isFinite(period.personWeeks) ||
    period.personWeeks <= 0
  ) {
    return;
  }
  const { from, to, burn, personWeeks } = period;
  return { from, to, burn, personWeeks, perPersonWeek: burn / personWeeks };
};

const growth = (before: number, after: number) => {
  if (before === 0) {
    return after === 0 ? "—" : "New";
  }
  return ((after - before) / before) * 100;
};

const compare = (source: Evidence, basis: Basis) => {
  const split = midpoint(source, basis);
  if (
    split === undefined ||
    !basis.provider.trim() ||
    !["tokens", "requests", "basis_points"].includes(basis.unit)
  ) {
    return;
  }
  const { provider, unit, to } = basis;
  const pair = quotaSeries(
    {
      ...source,
      history: source.history
        .filter((r) => r.at >= basis.from - minute && r.at <= to)
        .map((row) => ({
          ...row,
          routes: row.routes.filter((r) => r.provider === provider),
        })),
    },
    basis,
    provider
  );
  if (!pair) {
    return;
  }
  const draws = controls(pair.history, basis, split);
  if (!draws) {
    return;
  }
  const { periods } = aggregateHistory({
    now: to,
    periodCount: 2,
    readings: pair.history,
    enrollment: pair.roster,
    operations: pair.counters,
    providers: [],
    timezone: source.policy.zone,
    weekStartsOn: source.policy.weekStartsOn,
  });
  const previous = observed(periods[0], provider);
  const current = observed(periods[1], provider);
  if (
    !previous ||
    !current ||
    previous.from !== basis.from ||
    previous.burn !== draws.previous ||
    current.burn !== draws.current ||
    previous.to !== split ||
    current.from !== split ||
    current.to !== to
  ) {
    return;
  }
  // Change enrollment at the previous rate first. The residual is the
  // rate change at current exposure, including the interaction.
  const delta = current.burn - previous.burn;
  const effect =
    (current.personWeeks - previous.personWeeks) * previous.perPersonWeek;
  const usage = delta - effect;
  // Subtract the larger term last if cancellation lost a bit in the sum.
  const enrollment = effect + usage === delta ? effect : delta - usage;
  if (enrollment + usage !== delta) {
    return;
  }
  return {
    unit,
    previous,
    current,
    delta,
    enrollment,
    usage,
    burnGrowthPercent: growth(previous.burn, current.burn),
    rateGrowthPercent: growth(previous.perPersonWeek, current.perPersonWeek),
  };
};

// A date skipped inside either week can also make enrollment exposure
// impossible to compute, even when all three week boundaries exist.
export const compareWeeklyBurn = (source: Evidence, basis: Basis) => {
  try {
    return compare(source, basis);
  } catch (error) {
    if (error instanceof RangeError) {
      return;
    }
    throw error;
  }
};
