import { weeklyOnly } from "./readings.ts";
import type { Reading, RouteReading } from "./readings.ts";
import { matchedMeters, routeId } from "./refill-meters.ts";
import type { ReadingPair } from "./refill-meters.ts";

interface Load {
  readonly model: string;
  readonly amount: Readonly<Record<string, number>>;
}

export interface BoundaryUsage {
  unplaceable: boolean;
  readonly at: number;
  readonly observedAt: number;
  readonly undated: Map<string, number>;
  readonly undatedMeters: Set<string>;
  readonly combined: Map<string, { prior: number; next: number }>;
  readonly split: Map<string, { prior: number; next: number }>;
  readonly recovered: Map<string, { used: number; pooled: boolean }>;
  readonly priorLoads: Load[];
}

interface Group {
  readonly model: string;
  readonly unit: string;
  readonly fresh: Map<string, ReadingPair>;
  readonly ongoing: Map<string, ReadingPair>;
}

const groupFor = (
  groups: Map<string, Group>,
  route: RouteReading,
  meters: ReadingPair[]
) => {
  const [first, second] = meters;
  if (
    !first ||
    !second ||
    meters.length !== 2 ||
    first.reset === second.reset ||
    first.current.unit !== second.current.unit
  ) {
    return false;
  }
  const common = meters.find((m) => m.current.shared);
  const key = common
    ? JSON.stringify(["shared", common.current.bucket])
    : routeId(route);
  const group = groups.get(key) ?? {
    model: route.model,
    unit: first.current.unit,
    fresh: new Map<string, ReadingPair>(),
    ongoing: new Map<string, ReadingPair>(),
  };
  if (group.model !== route.model) {
    return false;
  }
  for (const meter of meters) {
    const counters = meter.reset ? group.fresh : group.ongoing;
    counters.set(meter.current.bucket, meter);
  }
  groups.set(key, group);
  return true;
};

// The same work must pass both limits. A shared bucket counts once,
// including when only one of its eligible accounts was active.
const distribute = (
  group: Group,
  result: BoundaryUsage,
  siblings: ReadonlyMap<string, ReadingPair[]>
) => {
  const fresh = [...group.fresh.values()];
  const ongoing = [...group.ongoing.values()];
  const total = ongoing.reduce((sum, m) => sum + m.debit, 0);
  const next = fresh.reduce((sum, m) => sum + m.debit, 0);
  const other = ongoing.flatMap((m) => siblings.get(m.current.bucket) ?? []);
  const prior = total - next - other.reduce((sum, m) => sum + m.debit, 0);
  if (!Number.isSafeInteger(total) || prior < 0) {
    return false;
  }
  for (const m of other) {
    if (m.debit > 0) {
      result.undated.set(m.current.bucket, m.debit);
      result.undatedMeters.add(m.current.bucket);
      result.unplaceable = true;
    }
  }
  const active = ongoing.filter((m) => m.debit > 0);
  if (prior > 0 && next > 0 && active.length > 1) {
    // The shared refill dates the combined debit without identifying
    // a split for either account. Retain one aggregate for both sides.
    result.unplaceable = true;
    const combined = { prior, next };
    for (const m of active) {
      result.combined.set(m.current.bucket, combined);
    }
  } else {
    assign(group, active, fresh.length, prior, next, result);
  }
  return prior === 0 || recover(fresh, prior, result);
};

const assign = (
  group: Group,
  active: readonly ReadingPair[],
  freshCount: number,
  prior: number,
  next: number,
  result: BoundaryUsage
) => {
  for (const m of active) {
    const earlier = active.length === 1 ? prior : Math.min(prior, m.debit);
    const later = active.length === 1 ? next : m.debit - earlier;
    result.split.set(m.current.bucket, { prior: earlier, next: later });
    if (earlier > 0) {
      if (
        (!m.old.shared && !m.available) ||
        earlier > m.old.remaining - m.old.reserved
      ) {
        // Occupancy constrains replay, but does not undo a measured debit.
        result.unplaceable = true;
      }
      // The old aggregate cannot establish the number of account
      // loads on a shared counter. Keep its total out of replay.
      if (freshCount > 1) {
        continue;
      }
      result.priorLoads.push({
        model: group.model,
        amount: { [group.unit]: earlier },
      });
    }
  }
};

const recover = (
  fresh: readonly ReadingPair[],
  prior: number,
  result: BoundaryUsage
) => {
  const [first] = fresh;
  if (
    !first ||
    fresh.some(
      (m) =>
        m.old.periodMs !== first.old.periodMs ||
        (m.old.limit !== first.old.limit &&
          (m.old.cadence !== "fixed" || first.old.cadence !== "fixed"))
    ) ||
    prior > fresh.reduce((sum, m) => sum + m.old.remaining, 0)
  ) {
    return false;
  }
  if (
    fresh.length === 1 &&
    ((!first.old.shared && !first.available) ||
      prior > first.old.remaining - first.old.reserved)
  ) {
    result.unplaceable = true;
  }
  // Equivalent counters with a common refill reveal the lost total,
  // not which account paid it. Keep it on the aggregate cycle only.
  result.recovered.set(first.old.bucket, {
    used: prior,
    pooled: fresh.length > 1,
  });
  return true;
};

// An independent sibling can explain part of the shared drop.
// Its own change cannot say which side of the other refill it used.
const continuingSibling = (meters: readonly ReadingPair[]) => {
  const shared = meters.find((m) => m.current.shared);
  const own = meters.find((m) => !m.current.shared);
  return meters.length === 2 &&
    shared &&
    own &&
    shared.current.unit === own.current.unit &&
    !shared.reset &&
    !own.reset
    ? { bucket: shared.current.bucket, own }
    : undefined;
};

const reconcile = (
  at: number,
  observedAt: number,
  groups: ReadonlyMap<string, Group>,
  siblings: ReadonlyMap<string, ReadingPair[]>,
  fullyReset: ReadonlySet<string>
) => {
  const result: BoundaryUsage = {
    unplaceable: false,
    at,
    observedAt,
    undated: new Map(),
    undatedMeters: new Set(),
    combined: new Map(),
    split: new Map(),
    recovered: new Map(),
    priorLoads: [],
  };
  // A sibling whose counters all reset can hide additional old spend.
  // Its shared refill cannot serve as a witness for just the other routes.
  for (const group of groups.values()) {
    if (
      [...group.fresh.keys()].some((bucket) => fullyReset.has(bucket)) ||
      !distribute(group, result, siblings)
    ) {
      return;
    }
  }
  return result;
};

export const boundaryUsage = (
  before: Reading,
  after: Reading,
  provider: string,
  at: number,
  weekStart = true
) => {
  const matches = matchedMeters(before, after, provider, at);
  if (!matches) {
    return;
  }
  const groups = new Map<string, Group>();
  const fullyReset = new Set<string>();
  const siblings = new Map<string, ReadingPair[]>();
  const independent: ReadingPair[][] = [];
  const week = 604_800_000;
  const weekRefilled = [...matches.values()].some((meters) =>
    meters.some((m) => m.reset && (m.current.periodMs ?? 0) >= week)
  );
  for (const [route, meters] of matches) {
    if (meters.every((m) => m.reset)) {
      for (const m of meters) {
        if (m.current.shared) {
          fullyReset.add(m.current.bucket);
        }
      }
      continue;
    }
    if (!meters.some((m) => m.reset) && meters.every((m) => m.debit === 0)) {
      continue;
    }
    if (meters.every((m) => !m.reset && !m.current.shared)) {
      // Work measured without a shorter limit cannot use another account's
      // refill of one. Within a reporting week its side of that cut has no
      // effect. A refilled week could have taken the work.
      if (weekStart || weekRefilled || !weeklyOnly(route)) {
        independent.push(meters);
      }
      continue;
    }
    const sibling = continuingSibling(meters);
    if (sibling !== undefined) {
      const related = siblings.get(sibling.bucket) ?? [];
      related.push(sibling.own);
      siblings.set(sibling.bucket, related);
      continue;
    }
    if (!groupFor(groups, route, meters)) {
      return;
    }
  }
  for (const bucket of siblings.keys()) {
    if (![...groups.values()].some((g) => g.ongoing.has(bucket))) {
      return;
    }
  }
  const result = reconcile(at, after.at, groups, siblings, fullyReset);
  return result && keepIndependent(result, independent, groups);
};

// Continuing counters on a separate account cannot date its work.
// Keep the debit once under the affected quota and exclude every
// matching meter from attribution across the reporting boundary.
const keepIndependent = (
  result: BoundaryUsage,
  independent: readonly ReadingPair[][],
  groups: ReadonlyMap<string, Group>
) => {
  for (const meters of independent) {
    const [first] = meters;
    if (
      !first ||
      meters.some(
        (m) => m.debit !== first.debit || m.current.unit !== first.current.unit
      )
    ) {
      return;
    }
    const affected =
      meters.find((m) =>
        [...groups.values()].some((g) =>
          [...g.fresh.values()].some(
            (f) =>
              f.old.periodMs === m.old.periodMs && f.old.unit === m.old.unit
          )
        )
      ) ?? first;
    result.unplaceable = true;
    result.undated.set(affected.current.bucket, affected.debit);
    for (const m of meters) {
      result.undatedMeters.add(m.current.bucket);
    }
  }
  return result;
};
