import { claudeWindowApplies } from "pool-routing/claude-windows";

import { nextBoundary } from "./calendar.ts";
import { claudeAlternatives } from "./claude-weeks.ts";
import { sharedFixedProject } from "./fixed-project.ts";
import { projectBudget } from "./metered-budget.ts";
import { coversMetered } from "./metered-coverage.ts";
import type { MeteredInventory } from "./metered-coverage.ts";
import {
  consistentOwnership,
  consistentScopes,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  observedInTime,
  outForPaidUsage,
  weeklyOnly,
  withdrawnByAdmin,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import type { ProviderStatus } from "./report.ts";
import { confirmingMinutes, settleBalances } from "./settled-balances.ts";

const minute = 60_000;
const hour = 60 * minute;
const horizon = 48 * hour;
export { horizon as forecastHorizon };
const epsilon = 1e-9;

interface Known extends WindowReading {
  readonly limit: number;
  readonly resetAt: number;
  readonly periodMs: number;
  readonly cadence: "fixed" | "calendar_month" | "calendar_day";
}

const verified = (w: WindowReading): w is Known =>
  w.limit !== null &&
  w.limit > 0 &&
  w.remaining >= 0 &&
  w.remaining <= w.limit &&
  w.periodMs !== null &&
  w.periodMs > 0 &&
  w.resetAt !== null &&
  w.resetAt > w.observedAt &&
  w.cadence !== undefined &&
  (w.cadence === "fixed" ||
    nextBoundary(w.resetAt, w.cadence, w.timeZone) !== null);

const advance = (w: Known, reset: number, at: number) => {
  if (w.cadence !== "fixed") {
    return nextBoundary(reset, w.cadence, w.timeZone);
  }
  const elapsed = Math.floor((at - reset) / w.periodMs) + 1;
  const next = reset + elapsed * w.periodMs;
  return Number.isSafeInteger(next) ? next : null;
};

interface Meter {
  readonly window: Known;
  readonly account: string;
  readonly model: string;
}

const meters = (routes: readonly RouteReading[]) => {
  if (!consistentScopes(routes)) {
    return;
  }
  const samples = new Map<string, Meter>();
  for (const route of routes) {
    if (
      !route.windows.length ||
      new Set(route.windows.map((w) => w.bucket)).size !== route.windows.length
    ) {
      return;
    }
    for (const window of route.windows) {
      if (!verified(window)) {
        return;
      }
      const prior = samples.get(window.bucket);
      // A balance shared across models has no trustworthy workload split.
      if (
        prior &&
        (prior.model !== route.model ||
          (!window.shared && prior.account !== route.account) ||
          JSON.stringify(prior.window) !== JSON.stringify(window))
      ) {
        return;
      }
      samples.set(window.bucket, {
        window,
        account: route.account,
        model: route.model,
      });
    }
  }
  return samples;
};

interface Usage {
  readonly meter: Meter;
  recent: number;
  total: number;
  duration: number;
  recentDuration: number;
  /** What the minutes took that only confirm the others. Some of it can still
   * be booked. */
  open: number;
  openDuration: number;
}

const consumed = (before: Known, after: Known) => {
  if (
    before.limit !== after.limit ||
    before.unit !== after.unit ||
    before.shared !== after.shared ||
    before.kind !== after.kind ||
    before.cadence !== after.cadence ||
    (before.cadence === "fixed" && before.periodMs !== after.periodMs) ||
    before.timeZone !== after.timeZone ||
    after.observedAt < before.observedAt
  ) {
    return;
  }
  if (before.resetAt === after.resetAt) {
    return before.remaining - after.remaining;
  }
  if (
    before.resetAt > after.observedAt ||
    advance(before, before.resetAt, before.resetAt) !== after.resetAt
  ) {
    return;
  }
  // Unused quota expires. The new balance measures only work after the refill.
  return after.limit - after.remaining;
};

// An old answer about paid use says nothing about now, like an old balance.
const leftOut = (route: RouteReading, at: number, now: number) =>
  withdrawnByAdmin(route) ||
  (outForPaidUsage(route) &&
    observedInTime(route, at, now, DEFAULT_MAX_SAMPLE_GAP_MS));

const sampleMeters = (
  provider: string,
  row: Reading,
  inventory: Set<string>
) => {
  // What an account does that is out takes nothing from those that serve.
  const routes = row.routes.filter(
    (route) => route.provider === provider && !leftOut(route, row.at, row.at)
  );
  if (
    row.unavailable === true ||
    routes.some(
      (route) =>
        route.unavailable === true ||
        !route.connected ||
        !observedInTime(route, row.at, row.at, DEFAULT_MAX_SAMPLE_GAP_MS)
    )
  ) {
    return;
  }
  // Shared buckets alone cannot reveal a missing sibling.
  const keys = new Set(
    routes.map((route) => JSON.stringify([route.account, route.model]))
  );
  if (keys.size !== routes.length) {
    return;
  }
  if (inventory.size === 0) {
    for (const key of keys) {
      inventory.add(key);
    }
  } else if (
    [...keys].some((key) => !inventory.has(key)) ||
    keys.size !== inventory.size
  ) {
    return;
  }
  return meters(routes);
};

// A verified refill can already show usage at the reset instant.
// Count it in (cutoff, end] without adding any observed time.
const addOpeningDebit = (
  sample: Usage,
  change: number,
  age: number,
  recentAge: number
) => {
  if (recentAge < 15 * minute) {
    sample.recent += change;
  }
  if (age < hour) {
    sample.total += change;
  }
};

const recordInterval = (
  sample: Usage,
  change: number,
  at: number,
  start: number,
  end: number,
  whole: boolean,
  confirmed: number
) => {
  const elapsed = at - start;
  if (at > confirmed) {
    // The newest reading can hold bookings that no other one shows.
    sample.open += at < end ? change : 0;
    sample.openDuration += elapsed;
    return true;
  }
  if (elapsed === 0) {
    addOpeningDebit(sample, change, end - at, confirmed - at);
    return true;
  }
  const recent = Math.max(0, at - Math.max(start, confirmed - 15 * minute));
  const total = Math.max(0, at - Math.max(start, end - hour));
  if (whole) {
    // Prorating a sample across a cutoff could round away a deficit.
    if (total !== elapsed || (recent !== 0 && recent !== elapsed)) {
      return false;
    }
    sample.total += change;
    sample.recent += recent === 0 ? 0 : change;
  } else {
    sample.total += (change * total) / elapsed;
    sample.recent += (change * recent) / elapsed;
  }
  sample.duration += total;
  sample.recentDuration += recent;
  return true;
};

const unused = (meter: Meter): Usage => ({
  meter,
  recent: 0,
  total: 0,
  duration: 0,
  recentDuration: 0,
  open: 0,
  openDuration: 0,
});

const follows = (
  prior: ReadonlyMap<string, Meter>,
  current: ReadonlyMap<string, Meter>,
  elapsed: number
) =>
  current.size === prior.size &&
  elapsed > 0 &&
  elapsed < DEFAULT_MAX_SAMPLE_GAP_MS;

const measure = (
  provider: string,
  history: readonly Reading[],
  end: number,
  whole = false,
  confirmed = end
) => {
  let prior: Map<string, Meter> | undefined;
  let previousAt = 0;
  const usage = new Map<string, Usage>();
  const inventory = new Set<string>();
  for (const row of history) {
    const { at } = row;
    const current = sampleMeters(provider, row, inventory);
    if (!current || current.size === 0) {
      return;
    }
    if (prior && !follows(prior, current, at - previousAt)) {
      return;
    }
    for (const [key, meter] of current) {
      if (!prior) {
        usage.set(key, unused(meter));
        continue;
      }
      const last = prior.get(key);
      const sample = usage.get(key);
      if (
        !last ||
        !sample ||
        last.model !== meter.model ||
        (!meter.window.shared && last.account !== meter.account)
      ) {
        return;
      }
      const change = consumed(last.window, meter.window);
      if (change === undefined || change < 0) {
        return;
      }
      const start =
        last.window.resetAt === meter.window.resetAt
          ? previousAt
          : last.window.resetAt;
      if (!recordInterval(sample, change, at, start, end, whole, confirmed)) {
        return;
      }
    }
    prior = current;
    previousAt = at;
  }
  return [...usage.values()];
};

interface Rate {
  readonly last15Minutes: number;
  readonly lastHour: number;
  readonly perMinute: number;
}
const rate = (short: number, long: number): Rate => ({
  last15Minutes: short,
  lastHour: long,
  perMinute: Math.max(short, long),
});

// For one account, two overlapping counters can measure the same work.
// Compare their rates instead of adding them. A pool-wide meter is another
// observation of the aggregate and also contributes at most once.
const aggregate = (samples: readonly Usage[], recent: boolean) => {
  const individual = new Map<string, number>();
  let shared = 0;
  for (const s of samples) {
    const [used, duration] = recent
      ? [s.recent, s.recentDuration]
      : [s.total, s.duration];
    // A rush in the newest minutes counts before they are confirmed.
    const perMinute = Math.max(
      (used * minute) / duration,
      ((used + s.open) * minute) / (duration + s.openDuration)
    );
    const { account, window } = s.meter;
    if (window.shared) {
      shared = Math.max(shared, perMinute);
    } else {
      individual.set(
        account,
        Math.max(individual.get(account) ?? 0, perMinute)
      );
    }
  }
  let sum = 0;
  for (const value of individual.values()) {
    sum += value;
  }
  return Math.max(shared, sum);
};

const ratesOf = (group: readonly Usage[]) => {
  const rates = new Map<string, Rate>();
  for (const [unit, values] of Map.groupBy(group, (s) => s.meter.window.unit)) {
    if (values.every((s) => s.duration && s.recentDuration)) {
      rates.set(unit, rate(aggregate(values, true), aggregate(values, false)));
    }
  }
  return rates;
};

const weeklyAccounts = (provider: string, latest: Reading | undefined) =>
  new Set(
    latest?.routes.flatMap((r) =>
      r.provider === provider && weeklyOnly(r) ? [r.account] : []
    )
  );

// Undefined unless accounts both with and without a shorter limit used it.
const separated = (group: readonly Usage[], without: ReadonlySet<string>) => {
  const weekly = group.filter((s) => without.has(s.meter.account));
  const other = group.filter((s) => !without.has(s.meter.account));
  return weekly.length > 0 && other.length > 0
    ? { weekly: ratesOf(weekly), other: ratesOf(other) }
    : undefined;
};

// The hour as the provider saw it. Only where its bookings came back does it
// end with the minutes that later readings confirm. What two of the newest ones
// show counts beyond the most that came back on any of its limits.
const measureSettled = (
  provider: string,
  history: readonly Reading[],
  end: number
) => {
  const { lifted, rows } = settleBalances(history);
  const back = lifted.get(provider);
  if (back === undefined) {
    return measure(provider, rows, end);
  }
  const confirmed = end - confirmingMinutes * minute;
  return measure(provider, rows, end, false, confirmed)?.map((s) => ({
    ...s,
    open: Math.max(0, s.open - back * s.meter.window.limit),
  }));
};

export const estimateBurn = (
  provider: string,
  history: readonly Reading[],
  now: number
) => {
  // Every capture describes a complete inventory. Do not bridge a missing
  // provider by joining the balances on either side of the gap.
  const ordered = history.toSorted((a, b) => a.at - b.at);
  const latest = ordered.at(-1);
  const end = latest?.at ?? now;
  const start = ordered.findLastIndex((row) => row.at <= end - hour);
  const samples =
    !latest ||
    latest.routes.some(
      (r) =>
        r.provider === provider &&
        !observedInTime(r, end, now, DEFAULT_MAX_SAMPLE_GAP_MS)
    )
      ? undefined
      : measureSettled(provider, ordered.slice(Math.max(0, start)), end);
  const demands = new Map<string, Map<string, Rate>>();
  const totals = new Map<string, Rate>();
  const separate: Separate = new Map();
  const without = weeklyAccounts(provider, latest);
  for (const [model, group] of Map.groupBy(
    samples ?? [],
    (sample) => sample.meter.model
  )) {
    const rates = ratesOf(group);
    for (const [unit, { last15Minutes, lastHour }] of rates) {
      const prior = totals.get(unit);
      totals.set(
        unit,
        rate(
          last15Minutes + (prior?.last15Minutes ?? 0),
          lastHour + (prior?.lastHour ?? 0)
        )
      );
    }
    demands.set(model, rates);
    const split = separated(group, without);
    if (split) {
      separate.set(model, split);
    }
  }
  const learning =
    samples === undefined ||
    !samples.length ||
    end > now ||
    start === -1 ||
    samples.some(
      (s) =>
        s.duration + s.openDuration < hour - minute ||
        s.recentDuration + s.openDuration < 14 * minute
    );
  return {
    learning,
    demands,
    separate,
    byUnit: Object.fromEntries(totals),
    byModel: Object.fromEntries(
      [...demands].map(([model, rates]) => [model, Object.fromEntries(rates)])
    ),
  };
};

type Rates = ReadonlyMap<string, Rate>;
// Only for a model served both with and without a limit shorter than a week.
type Separate = Map<string, { readonly weekly: Rates; readonly other: Rates }>;

interface Balance {
  readonly window: Known;
  left: number;
  reset: number;
}
interface Limit {
  readonly balance: Balance;
  readonly cost: number;
}

const canAllocate = (route: RouteReading) =>
  route.connected && route.healthy && route.streams < route.maxStreams;

const weeklyKey = (model: string) => JSON.stringify([model]);

// Work measured without a shorter limit has an unknown cost on one, so only
// accounts without it can take that work. Other work can go to either, and
// uses the accounts it was measured on first.
const demandsOn = (
  route: RouteReading,
  {
    demands,
    separate,
  }: Pick<ReturnType<typeof estimateBurn>, "demands" | "separate">
) => {
  const split = separate.get(route.model);
  if (!split) {
    return [{ key: route.model, rates: demands.get(route.model) }];
  }
  const other = { key: route.model, rates: split.other };
  return weeklyOnly(route)
    ? [{ key: weeklyKey(route.model), rates: split.weekly }, other]
    : [other];
};

const reserve = (
  routes: readonly RouteReading[],
  burn: Pick<ReturnType<typeof estimateBurn>, "demands" | "separate">
) => {
  const balances = new Map<string, Balance>();
  const groups = new Map<string, Limit[][]>();
  const ordered = burn.separate.size
    ? routes.toSorted((a, b) => Number(weeklyOnly(a)) - Number(weeklyOnly(b)))
    : routes;
  for (const route of ordered) {
    for (const { key, rates } of demandsOn(route, burn)) {
      if (!rates) {
        return;
      }
      const limits: Limit[] = [];
      for (const w of route.windows) {
        const cost = rates.get(w.unit)?.perMinute;
        if (!verified(w) || cost === undefined) {
          return;
        }
        const balance = balances.get(w.bucket) ?? {
          window: w,
          left: Math.max(0, w.remaining - w.reserved),
          reset: w.resetAt,
        };
        balances.set(w.bucket, balance);
        if (cost > 0) {
          limits.push({ balance, cost });
        }
      }
      if (!limits.length) {
        continue;
      }
      const alternatives = groups.get(key) ?? [];
      if (
        canAllocate(route) &&
        [...rates].every(
          ([unit, r]) =>
            r.perMinute === 0 ||
            limits.some((l) => l.balance.window.unit === unit)
        )
      ) {
        alternatives.push(limits);
      }
      groups.set(key, alternatives);
    }
  }
  return { balances, groups };
};

// The same share of a minute's work must fit every limit on one route.
const allocate = (routes: readonly Limit[][]) => {
  let pending = 1;
  let binding: Limit | undefined;
  for (const limits of routes) {
    let share = pending;
    for (const limit of limits) {
      const available = limit.balance.left / limit.cost;
      if (available < share) {
        share = available;
        binding = limit;
      }
    }
    for (const { balance, cost } of limits) {
      balance.left = Math.max(0, balance.left - share * cost);
    }
    pending -= share;
    if (pending <= epsilon) {
      return;
    }
  }
  return {
    unit: binding?.balance.window.unit ?? null,
    deficit: binding ? pending * binding.cost : null,
    nextResetAt: binding?.balance.reset ?? null,
  };
};

// Work of the accounts without a shorter limit may have no place now while
// another account has capacity left. What it would cost there is unknown, so
// this proves no lack of capacity. Balances decide, since an idle account can
// serve too.
const servedElsewhere = (
  routes: readonly RouteReading[],
  balances: ReadonlyMap<string, Balance>,
  { separate }: Pick<ReturnType<typeof estimateBurn>, "separate">,
  blocked: string
) =>
  routes.some(
    (r) =>
      separate.has(r.model) &&
      weeklyKey(r.model) === blocked &&
      !weeklyOnly(r) &&
      canAllocate(r) &&
      r.windows.every((w) => (balances.get(w.bucket)?.left ?? 0) > 0)
  );

const simulate = (
  routes: readonly RouteReading[],
  burn: ReturnType<typeof estimateBurn>,
  now: number
) => {
  const inventory = reserve(routes, burn);
  if (!inventory || burn.learning) {
    return;
  }
  const { balances, groups } = inventory;
  const unplaced = new Set<string>();
  let uncertain = false;
  const nextResetAt = Math.min(...[...balances.values()].map((b) => b.reset));
  for (let offset = minute; offset <= horizon; offset += minute) {
    const at = now + offset;
    for (const b of balances.values()) {
      if (b.reset > at) {
        continue;
      }
      const reset = advance(b.window, b.reset, at);
      if (reset === null || reset <= at) {
        return;
      }
      b.reset = reset;
      b.left = b.window.limit;
    }
    for (const [key, alternatives] of groups) {
      const gap = allocate(alternatives);
      if (!gap) {
        // A refill gave this work a place again. Follow it from here.
        unplaced.delete(key);
        continue;
      }
      if (offset === minute && servedElsewhere(routes, balances, burn, key)) {
        // Other work can still run out, and does so at a known rate.
        unplaced.add(key);
        uncertain = true;
      }
      if (!unplaced.has(key)) {
        return { ...gap, exhaustionAt: at };
      }
    }
  }
  return uncertain
    ? undefined
    : { exhaustionAt: null, nextResetAt, deficit: null, unit: null };
};

const statusOf = (
  routes: readonly RouteReading[],
  at: number,
  now: number,
  consistent: boolean
) => {
  const times = routes.flatMap((route) => [
    route.observedAt,
    ...route.windows.map((w) => w.observedAt),
  ]);
  if (
    at > now ||
    times.some((t) => t > at) ||
    now > Number.MAX_SAFE_INTEGER - horizon
  ) {
    return "learning";
  }
  if (
    now - at >= DEFAULT_MAX_SAMPLE_GAP_MS ||
    times.some((t) => now - t >= DEFAULT_MAX_SAMPLE_GAP_MS)
  ) {
    return "stale";
  }
  if (routes.every((r) => !r.connected)) {
    return "disconnected";
  }
  // A refill between polls is not a missed poll or evidence of exhaustion.
  if (
    !consistent ||
    routes.some(
      (route) => !observedInTime(route, at, now, DEFAULT_MAX_SAMPLE_GAP_MS)
    )
  ) {
    return "learning";
  }
  if (
    routes.every((r) => !r.connected || !r.healthy || r.streams >= r.maxStreams)
  ) {
    return "exhausted";
  }
  return null;
};

// Call only after checking a single model with identical shared counters.
// Validate every alias before selecting one copy of the balances.
export const sharedProjection = (
  provider: string,
  history: readonly Reading[],
  now: number
) => {
  const ordered = history.toSorted((a, b) => a.at - b.at);
  const last = ordered.at(-1);
  if (!last || last.at > now || now > Number.MAX_SAFE_INTEGER - horizon) {
    return;
  }
  const routes = last.routes.filter((r) => r.provider === provider);
  if (
    !routes.every((r) =>
      observedInTime(r, last.at, now, DEFAULT_MAX_SAMPLE_GAP_MS)
    )
  ) {
    return;
  }
  const route =
    routes.find((r) => r.healthy && r.streams < r.maxStreams) ?? routes[0];
  const start = ordered.findLastIndex((row) => row.at <= last.at - hour);
  if (!route || start === -1 || !route.windows.every(verified)) {
    return;
  }
  const samples = measure(provider, ordered.slice(start), last.at, true);
  if (
    !samples ||
    samples.length === 0 ||
    samples.some(
      (s) => s.duration < hour - minute || s.recentDuration < 14 * minute
    )
  ) {
    return;
  }
  return projectBudget(samples, route.windows, now, horizon, advance);
};

const checkedProjection = (
  provider: string,
  history: readonly Reading[],
  now: number,
  expected: MeteredInventory | null
) =>
  Number.isSafeInteger(now) &&
  now >= 0 &&
  coversMetered(provider, history, expected)
    ? sharedProjection(provider, history, now)?.status
    : undefined;

// Keep the general allocator for other scopes and measurements that require
// prorating or a peak that cannot be expressed in sixtieths.
const fixedBudget = (
  provider: string,
  ordered: readonly Reading[],
  now: number
) => {
  const last = ordered.at(-1);
  if (!last || !Number.isSafeInteger(now)) {
    return;
  }
  const start = ordered.findLastIndex((row) => row.at <= last.at - hour);
  if (start === -1) {
    return;
  }
  const rows = ordered.slice(start);
  return sharedFixedProject(provider, rows)
    ? sharedProjection(provider, rows, now)?.status
    : undefined;
};

// An account an administrator disconnected stays paid for and declared,
// but it is out of capacity and out of every health judgement. So does one
// that would spend money beyond its plan, as long as its readings say so.
const serving = (last: Reading | undefined, provider: string, now: number) => {
  const declared =
    last?.routes.filter((route) => route.provider === provider) ?? [];
  const routes = declared.filter(
    (route) => last === undefined || !leftOut(route, last.at, now)
  );
  const paid = new Set(declared.map((r) => r.account)).size;
  let withdrawn: "some" | "all" | undefined;
  if (routes.length < declared.length) {
    withdrawn = routes.length === 0 ? "all" : "some";
  }
  // Every account out on purpose: no capacity, and nothing stale about it.
  const retired = withdrawn === "all" && last?.unavailable !== true;
  return { routes, paid, withdrawn, retired };
};

const marked = <T extends object>(
  status: T,
  withdrawn: "some" | "all" | undefined
) => {
  if (withdrawn === undefined) {
    return status;
  }
  return { ...status, withdrawn };
};

// Reservations affect which alternatives can serve a turn. Only an actual
// zero omitted from the model's projection can override that forecast.
type ProjectedDemand = ReturnType<typeof estimateBurn>["demands"];
const unprojectedZero = (r: RouteReading, projected?: ProjectedDemand) => {
  const rates = projected?.get(r.model);
  return r.windows.some(
    (w) =>
      w.kind === "quota" &&
      w.remaining === 0 &&
      (rates?.get(w.unit)?.perMinute ?? 0) === 0
  );
};

// Whether a limit leaves no room for one more turn. As in admission, another
// Claude family's week does that only once it is empty.
const isFull = (r: RouteReading, w: WindowReading) =>
  w.remaining === 0 ||
  (w.remaining <= w.reserved &&
    (w.shared ||
      w.claudeWindow === undefined ||
      claudeWindowApplies(r.model, w.claudeWindow)));

// A Claude fallback may omit a different family's zero, but no other limit.
const spendableFallback = (r: RouteReading) =>
  r.windows.every((w) => w.remaining === 0 || !isFull(r, w));

const noQuota = (
  routes: readonly RouteReading[],
  at: number,
  now: number,
  projected?: ProjectedDemand
) => {
  // Occupied streams and cooldowns prevent a new turn, but they do not
  // erase an observed zero. Reservations alone cannot establish one.
  if (
    !routes.some(
      (r) =>
        r.connected &&
        r.billing === "quota" &&
        r.windows.every(verified) &&
        unprojectedZero(r, projected)
    )
  ) {
    return false;
  }
  const available = routes.filter(canAllocate);
  if (
    !available.every(
      (r) =>
        r.billing === "quota" &&
        r.windows.every(verified) &&
        r.windows.some((w) => isFull(r, w))
    )
  ) {
    return false;
  }
  for (const group of Map.groupBy(available, (r) => r.account).values()) {
    if (claudeAlternatives(group, at, now).some(spendableFallback)) {
      return false;
    }
  }
  return true;
};

// Demand attribution needs a common scope per model. A zero needs only
// agreement among readings that actually refer to the same bucket.
const confirmedEmptyBalance = (
  routes: readonly RouteReading[],
  last: Reading | undefined,
  now: number,
  projected?: ProjectedDemand
) => {
  if (!last || !noQuota(routes, last.at, now, projected)) {
    return false;
  }
  const counters = new Map<string, string>();
  for (const route of routes) {
    for (const w of route.windows) {
      const value = JSON.stringify([
        w.kind,
        w.unit,
        w.cadence,
        w.timeZone,
        w.periodMs,
        w.limit,
        w.resetAt,
        w.remaining,
        w.reserved,
        w.observedAt,
      ]);
      const previous = counters.get(w.bucket);
      if (previous !== undefined && value !== previous) {
        return false;
      }
      counters.set(w.bucket, value);
    }
  }
  return true;
};

const measuredStatus = (
  status: Omit<typeof ProviderStatus.Type, "state">,
  simulation:
    | Pick<
        typeof ProviderStatus.Type,
        "deficit" | "exhaustionAt" | "nextResetAt" | "unit"
      >
    | undefined,
  now: number
): typeof ProviderStatus.Type => {
  if (!simulation) {
    return { ...status, state: "learning" };
  }
  if (simulation.exhaustionAt === null) {
    return { ...status, ...simulation, state: "healthy" };
  }
  return {
    ...status,
    ...simulation,
    state: simulation.exhaustionAt <= now + minute ? "exhausted" : "low",
  };
};

export const forecast = (
  provider: string,
  history: readonly Reading[],
  now: number,
  ...coverage: [] | [expected: MeteredInventory | null]
): typeof ProviderStatus.Type => {
  const ordered = history.toSorted((a, b) => a.at - b.at);
  const last = ordered.at(-1);
  const { routes, paid, withdrawn, retired } = serving(last, provider, now);
  const consistent = consistentOwnership(routes);
  const healthy = new Set(
    routes.flatMap((r) =>
      consistent &&
      last &&
      last.unavailable !== true &&
      r.unavailable !== true &&
      r.connected &&
      r.healthy &&
      r.windows.length > 0 &&
      observedInTime(r, last.at, now, DEFAULT_MAX_SAMPLE_GAP_MS)
        ? [r.account]
        : []
    )
  ).size;
  const status = marked(
    {
      provider,
      paid,
      healthy,
      exhaustionAt: null,
      nextResetAt: null,
      deficit: null,
      unit: null,
    },
    withdrawn
  );
  if (retired) {
    return { ...status, state: "disconnected" };
  }
  const state =
    !last ||
    last.unavailable === true ||
    !routes.length ||
    routes.some((r) => r.unavailable === true)
      ? "stale"
      : statusOf(routes, last.at, now, consistent);
  // Check the independent inventory before a saturated route can report an ETA.
  const checked = coverage.length
    ? checkedProjection(provider, history, now, coverage[0])
    : undefined;
  if (coverage.length && !checked) {
    return {
      ...status,
      healthy: 0,
      state: state === null || state === "exhausted" ? "learning" : state,
    };
  }
  if (state !== null) {
    return {
      ...status,
      state,
      exhaustionAt: state === "exhausted" ? now : null,
    };
  }
  if (!consistentScopes(routes)) {
    // Shared primary and weekly windows can prove a current zero even
    // when demand in their common unit cannot be attributed.
    if (confirmedEmptyBalance(routes, last, now)) {
      return { ...status, state: "exhausted", exhaustionAt: now };
    }
    return { ...status, state: "learning" };
  }
  const projection = checked ?? fixedBudget(provider, ordered, now);
  if (projection) {
    return measuredStatus(status, projection, now);
  }
  const burn = estimateBurn(provider, history, now);
  const simulation = simulate(routes, burn, now);
  // Partial history can show demand without supporting a forecast.
  const projected = simulation === undefined ? undefined : burn.demands;
  if (confirmedEmptyBalance(routes, last, now, projected)) {
    return { ...status, state: "exhausted", exhaustionAt: now };
  }
  return measuredStatus(status, simulation, now);
};
