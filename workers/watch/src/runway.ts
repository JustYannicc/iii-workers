import { bridgeReadings } from "./bridged-readings.ts";
import { claudeAlternatives } from "./claude-weeks.ts";
import { betweenPeriods } from "./ended-limits.ts";
import { sharedFixedProject } from "./fixed-project.ts";
import {
  advance,
  consumed,
  holdsBack,
  known,
  leadOf,
  measureOf,
} from "./limit-periods.ts";
import type { Known } from "./limit-periods.ts";
import { leftOut, measuredRoutes, routeKey } from "./measured-routes.ts";
import { projectBudget } from "./metered-budget.ts";
import { coversMetered } from "./metered-coverage.ts";
import type { MeteredInventory } from "./metered-coverage.ts";
import {
  consistentOwnership,
  consistentScopes,
  DEFAULT_MAX_SAMPLE_GAP_MS,
  observedInTime,
  weeklyOnly,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import type { ProviderStatus } from "./report.ts";
import { confirmingMinutes, settleBalances } from "./settled-balances.ts";

const minute = 60_000;
const hour = 60 * minute;
const horizon = 48 * hour;
export { horizon as forecastHorizon };
const epsilon = 1e-9;

/** How long before the end people hear of it. A rate counts for four times as
 * long as it was measured, so a short rush warns only close to the end. */
const ahead = { hour: 4 * hour, quarter: hour } as const;
/** A warning ends once the work would last this much longer, and one account
 * has this share of all its limits left. */
const recoveredStretch = 1.5;
const recoveredShare = 0.1;

interface Meter {
  readonly window: Known;
  readonly account: string;
  readonly model: string;
  readonly lead: number;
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
    for (const w of route.windows) {
      const window = known(w);
      if (!window) {
        return;
      }
      const prior = samples.get(window.bucket);
      // Which model used a balance does not show. The models of one
      // subscription can take each other's place, so their work counts as one.
      // A balance shared by accounts has no trustworthy split.
      if (
        prior &&
        ((prior.model !== route.model &&
          (window.shared || route.billing !== "quota")) ||
          (!window.shared && prior.account !== route.account) ||
          JSON.stringify(prior.window) !== JSON.stringify(window))
      ) {
        return;
      }
      if (!prior) {
        samples.set(window.bucket, {
          window,
          account: route.account,
          lead: leadOf(route),
          model: route.model,
        });
      }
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

const sampleMeters = (
  routes: readonly RouteReading[] | undefined,
  inventory: Set<string>
) => {
  if (!routes) {
    return;
  }
  // Shared buckets alone cannot reveal a missing sibling.
  const keys = new Set(routes.map(routeKey));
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
  const routesIn = measuredRoutes(provider, history);
  for (const row of history) {
    const { at } = row;
    const current = sampleMeters(routesIn(row), inventory);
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
      const change = consumed(last.window, meter.window, meter.lead);
      if (!change || change.used < 0) {
        return;
      }
      const { since = previousAt, used } = change;
      if (!recordInterval(sample, used, at, since, end, whole, confirmed)) {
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

/** The rate of each limit that the same work takes from. */
type Rates = ReadonlyMap<string, Rate & { readonly unit: string }>;

const ratesOf = (group: readonly Usage[]): Rates => {
  const rates = new Map<string, Rate & { readonly unit: string }>();
  for (const [key, values] of Map.groupBy(group, (s) =>
    measureOf(s.meter.window)
  )) {
    const [first] = values;
    if (first && values.every((s) => s.duration && s.recentDuration)) {
      const { unit } = first.meter.window;
      rates.set(key, {
        ...rate(aggregate(values, true), aggregate(values, false)),
        unit,
      });
    }
  }
  return rates;
};

// Two limits of one unit can measure the same work. The faster one tells.
const byUnitOf = (rates: Rates) => {
  const units = new Map<string, Rate>();
  for (const { last15Minutes, lastHour, unit } of rates.values()) {
    const prior = units.get(unit);
    units.set(
      unit,
      rate(
        Math.max(last15Minutes, prior?.last15Minutes ?? 0),
        Math.max(lastHour, prior?.lastHour ?? 0)
      )
    );
  }
  return units;
};

/** The models that take from the same limits, by model. */
const sharingModels = (routes: readonly RouteReading[]) => {
  const groups = new Map<string, Set<string>>();
  const owners = new Map<string, string>();
  for (const { model, windows } of routes) {
    let group = groups.get(model) ?? new Set([model]);
    groups.set(model, group);
    for (const { bucket } of windows) {
      const other = groups.get(owners.get(bucket) ?? model);
      owners.set(bucket, model);
      if (other && other !== group) {
        group = new Set([...other, ...group]);
        for (const name of group) {
          groups.set(name, group);
        }
      }
    }
  }
  return groups;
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
  if (weekly.length === 0 || other.length === 0) {
    return;
  }
  const [own, rates] = [ratesOf(weekly), ratesOf(other)];
  // Only accounts without the shorter limit may report the week of one model
  // family. The other work takes no more from it than theirs, as far as known.
  const works = [...rates.values()].some((r) => r.perMinute > 0);
  const lacking = [...own].flatMap(([key, r]) =>
    rates.has(key)
      ? []
      : [[key, works ? r : { ...rate(0, 0), unit: r.unit }] as const]
  );
  return { weekly: own, other: new Map([...rates, ...lacking]) };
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

const lacksMinutes = (samples: readonly Usage[]) =>
  samples.length === 0 ||
  samples.some(
    (s) =>
      s.duration + s.openDuration < hour - minute ||
      s.recentDuration + s.openDuration < 14 * minute
  );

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
  const demands = new Map<string, Rates>();
  const totals = new Map<string, Rate>();
  const separate: Separate = new Map();
  const without = weeklyAccounts(provider, latest);
  const sharing = sharingModels(
    latest?.routes.filter((r) => r.provider === provider) ?? []
  );
  for (const [models, group] of Map.groupBy(samples ?? [], ({ meter }) =>
    sharing.get(meter.model)
  )) {
    const rates = ratesOf(group);
    for (const [unit, { last15Minutes, lastHour }] of byUnitOf(rates)) {
      const prior = totals.get(unit);
      totals.set(
        unit,
        rate(
          last15Minutes + (prior?.last15Minutes ?? 0),
          lastHour + (prior?.lastHour ?? 0)
        )
      );
    }
    const split = separated(group, without);
    for (const model of models ?? []) {
      demands.set(model, rates);
      if (split) {
        separate.set(model, split);
      }
    }
  }
  const learning =
    samples === undefined || end > now || start === -1 || lacksMinutes(samples);
  return {
    learning,
    demands,
    separate,
    sharing,
    byUnit: Object.fromEntries(totals),
    byModel: Object.fromEntries(
      [...demands].map(([model, rates]) => [
        model,
        Object.fromEntries(byUnitOf(rates)),
      ])
    ),
  };
};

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

// Full streams are free again in minutes. The balance behind them stays.
const canServe = (route: RouteReading) =>
  route.billing === "quota"
    ? route.connected && route.healthy
    : canAllocate(route);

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

/** Which measured rate goes on, and for how long. */
interface Pace {
  readonly of: (measured: Rate) => number;
  readonly through: number;
}
const metered: readonly Pace[] = [{ of: (r) => r.perMinute, through: horizon }];
const subscribed: readonly Pace[] = [
  { of: (r) => r.last15Minutes, through: ahead.quarter },
  { of: (r) => r.lastHour, through: ahead.hour },
];

// Only a paid project has limits that follow the calendar.
const subscription = (route: RouteReading) =>
  route.billing === "quota" &&
  route.windows.every((w) => w.cadence === "fixed");

const reserve = (
  routes: readonly RouteReading[],
  burn: Pick<ReturnType<typeof estimateBurn>, "demands" | "separate">,
  pace: Pace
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
      for (const reading of route.windows) {
        const measured = rates.get(measureOf(reading));
        const w = known(reading);
        if (!w || measured === undefined) {
          return;
        }
        const balance = balances.get(w.bucket) ?? {
          window: w,
          left: Math.max(0, w.remaining - w.reserved),
          reset: w.resetAt,
        };
        balances.set(w.bucket, balance);
        const cost = pace.of(measured);
        if (cost > 0) {
          limits.push({ balance, cost });
        } else if (w.kind === "quota" && w.remaining === 0) {
          // Nothing goes there before the refill, however little it took.
          limits.push({ balance, cost: epsilon });
        }
      }
      const used = [...rates.values()].filter((r) => pace.of(r) > 0);
      if (!used.length) {
        continue;
      }
      const alternatives = groups.get(key) ?? [];
      if (
        canServe(route) &&
        used.every(({ unit }) => route.windows.some((w) => w.unit === unit))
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
    // An empty limit that nothing was measured on has no amount to miss.
    deficit: binding && binding.cost > epsilon ? pending * binding.cost : null,
    nextResetAt: binding?.balance.window.undated
      ? null
      : (binding?.balance.reset ?? null),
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

interface Outlook {
  readonly exhaustionAt: number | null;
  readonly nextResetAt: number | null;
  readonly deficit: number | null;
  readonly unit: string | null;
}

const simulate = (
  routes: readonly RouteReading[],
  burn: ReturnType<typeof estimateBurn>,
  now: number,
  pace: Pace
): Outlook | undefined => {
  const inventory = reserve(routes, burn, pace);
  if (!inventory) {
    return;
  }
  const { balances, groups } = inventory;
  const unplaced = new Set<string>();
  let uncertain = false;
  const resets = [...balances.values()].flatMap((b) =>
    b.window.undated ? [] : [b.reset]
  );
  const nextResetAt = resets.length > 0 ? Math.min(...resets) : null;
  for (let offset = minute; offset <= pace.through; offset += minute) {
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

const lasts = (outlook: Outlook) => outlook.exhaustionAt === null;

// Every one of these has to last.
const soonest = (outlooks: readonly (Outlook | undefined)[]) => {
  const certain = outlooks.filter((o) => o !== undefined);
  const [first] = certain
    .filter((o) => !lasts(o))
    .toSorted((a, b) => (a.exhaustionAt ?? 0) - (b.exhaustionAt ?? 0));
  if (first) {
    return first;
  }
  return certain.length < outlooks.length
    ? undefined
    : certain.toSorted(
        (a, b) => (a.nextResetAt ?? Infinity) - (b.nextResetAt ?? Infinity)
      )[0];
};

/** What the measured use does to the balances. `stretch` looks further ahead. */
const outlookOf = (
  routes: readonly RouteReading[],
  burn: ReturnType<typeof estimateBurn>,
  now: number,
  stretch = 1
) => {
  if (burn.learning) {
    return;
  }
  // Work can go on with another model of the same subscriptions, so the week of
  // one model family alone is no lack of capacity. Each model of an account is one
  // more way to place it.
  const groups = Map.groupBy(
    routes.filter((r) => r.connected || r.billing !== "quota"),
    (r) => burn.sharing.get(r.model)
  );
  return soonest(
    [...groups.values()].flatMap((group) => {
      const model = group[0]?.model ?? "";
      const own = group.map((r) => ({
        ...r,
        model,
        windows: r.windows.filter((w) => holdsBack(r.model, w)),
      }));
      const paces = own.every(subscription)
        ? subscribed.map((p) => ({ ...p, through: p.through * stretch }))
        : metered;
      return paces.map((pace) => simulate(own, burn, now, pace));
    })
  );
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
  const windows = route?.windows.flatMap((w) => known(w) ?? []) ?? [];
  if (!route || start === -1 || windows.length < route.windows.length) {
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
  return projectBudget(samples, windows, now, horizon, advance);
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
      (rates?.get(measureOf(w))?.perMinute ?? 0) === 0
  );
};

// Whether a limit leaves no room for one more turn. As in admission, another
// Claude family's week does that only once it is empty.
const isFull = (r: RouteReading, w: WindowReading) =>
  w.remaining === 0 ||
  (w.remaining <= w.reserved && (w.shared || holdsBack(r.model, w)));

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
        r.windows.every(known) &&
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
        r.windows.every(known) &&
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

type Between = ReturnType<typeof betweenPeriods>;
const someRefilled = (between: Between) =>
  [...between.values()].some(({ canServe: ready }) => ready);

// An account between two periods is not unread, so the others decide whether the
// readings are stale. Only while its last balances are current can the forecast
// go on with them. Without them the pool is exhausted only if this account can't
// serve either, because its streams are full or another of its limits is empty.
const providerState = (
  routes: readonly RouteReading[],
  last: Reading | undefined,
  now: number,
  consistent: boolean,
  between: Between
) => {
  if (!last || last.unavailable === true || routes.length === 0) {
    return "stale";
  }
  const unseen = routes.filter(
    (r) =>
      between.has(r.account) &&
      (r.unavailable === true ||
        !observedInTime(r, last.at, now, DEFAULT_MAX_SAMPLE_GAP_MS))
  );
  const others = routes.filter((r) => !unseen.includes(r));
  if (others.some((r) => r.unavailable === true)) {
    return "stale";
  }
  const state =
    others.length === 0
      ? "exhausted"
      : statusOf(others, last.at, now, consistent);
  if (unseen.length === 0 || state === "stale") {
    return state;
  }
  // Anything else that is known of the others leaves open whether they can serve.
  const empty =
    state === "exhausted" ||
    state === "disconnected" ||
    (state === null && confirmedEmptyBalance(others, last, now));
  return empty && !someRefilled(between) ? "exhausted" : "learning";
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

// An account with some of every limit left for one of its models.
const someLeft = (routes: readonly RouteReading[]) =>
  routes.some(
    (r) =>
      r.connected &&
      r.healthy &&
      r.windows.every(
        (w) =>
          !holdsBack(r.model, w) ||
          w.limit === null ||
          w.remaining >= w.limit * recoveredShare
      )
  );

// The rate takes no answer older than two minutes. An account whose balance is
// older stays unread, and its last answer stands for it.
const inOrder = (history: readonly Reading[]) =>
  bridgeReadings(
    history.toSorted((a, b) => a.at - b.at),
    ["claude"],
    DEFAULT_MAX_SAMPLE_GAP_MS
  );

/** Whether an open capacity incident goes on. A pool at the edge would warn
 * again and again, and one that is almost empty is still short when its people
 * go home. */
export const staysShort = (
  provider: string,
  history: readonly Reading[],
  now: number
) => {
  const ordered = inOrder(history);
  const { routes } = serving(ordered.at(-1), provider, now);
  if (!routes.some((r) => r.billing === "quota")) {
    return false;
  }
  const burn = estimateBurn(provider, ordered, now);
  const further = outlookOf(routes, burn, now, recoveredStretch);
  return !someLeft(routes) || (further !== undefined && !lasts(further));
};

const assess = (
  provider: string,
  history: readonly Reading[],
  now: number,
  between: Between,
  ...coverage: [] | [expected: MeteredInventory | null]
): typeof ProviderStatus.Type => {
  const ordered = inOrder(history);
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
  const state = providerState(routes, last, now, consistent, between);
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
  const burn = estimateBurn(provider, ordered, now);
  const simulation = outlookOf(routes, burn, now);
  // Partial history can show demand without supporting a forecast.
  const projected = simulation === undefined ? undefined : burn.demands;
  if (confirmedEmptyBalance(routes, last, now, projected)) {
    return { ...status, state: "exhausted", exhaustionAt: now };
  }
  return measuredStatus(status, simulation, now);
};

export const forecast = (
  provider: string,
  history: readonly Reading[],
  now: number,
  ...coverage: [] | [expected: MeteredInventory | null]
): typeof ProviderStatus.Type => {
  const recorded = history.toSorted((a, b) => a.at - b.at);
  const between = betweenPeriods(provider, recorded, now);
  const status = assess(provider, recorded, now, between, ...coverage);
  // The limit that ended was refilled, so this account may well serve. Its next
  // answer tells.
  return status.state === "exhausted" && someRefilled(between)
    ? {
        ...status,
        deficit: null,
        exhaustionAt: null,
        nextResetAt: null,
        state: "learning",
        unit: null,
      }
    : status;
};
