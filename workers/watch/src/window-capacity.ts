import { weeklyOnly } from "./readings.ts";
import type { RouteReading } from "./readings.ts";

interface Slot {
  readonly limit: number;
  readonly resetAt: number;
  readonly periodMs: number;
}

export type FixedLimits = ReadonlyMap<string, readonly Slot[]>;

const keyFor = (model: string, unit: string, period: number) =>
  JSON.stringify([model, unit, period]);

// Only pool independent fixed balances when there is one comparable
// counter per account for this model. Keep overlapping caps separate.
export const groupFixed = <T>(
  routes: readonly RouteReading[],
  collect: (slot: Slot, remaining: number) => T
): ReadonlyMap<string, readonly T[]> => {
  const groups = new Map<string, T[]>();
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const route of routes) {
    if (route.billing !== "quota") {
      continue;
    }
    for (const window of route.windows) {
      const { periodMs, limit, resetAt } = window;
      if (
        window.shared ||
        window.kind !== "quota" ||
        window.cadence !== "fixed" ||
        periodMs === null ||
        periodMs <= 0 ||
        limit === null ||
        resetAt === null
      ) {
        continue;
      }
      const key = keyFor(route.model, window.unit, periodMs);
      const id = JSON.stringify([key, route.account]);
      if (seen.has(id)) {
        ambiguous.add(key);
      }
      seen.add(id);
      const slots = groups.get(key) ?? [];
      slots.push(collect({ limit, resetAt, periodMs }, window.remaining));
      groups.set(key, slots);
    }
  }
  for (const key of ambiguous) {
    groups.delete(key);
  }
  return groups;
};

// Training sees the plan and its reset schedule, never the next week's spend.
export const fixedLimits = (routes: readonly RouteReading[]): FixedLimits =>
  groupFixed(routes, (slot) => slot);

const opening = (slot: Slot, at: number) =>
  slot.resetAt +
  Math.floor((at - slot.resetAt) / slot.periodMs) * slot.periodMs;

// One slice per common interval, starting at the most recent refill of
// any participating account. Include idle accounts in the supply.
export const splitWindows = (limits: FixedLimits) => {
  const split = new Map<string, readonly Slot[]>();
  for (const [key, slots] of limits) {
    const [first] = slots;
    if (
      first &&
      slots.some(
        (slot) =>
          slot.limit !== first.limit ||
          opening(slot, first.resetAt) !== first.resetAt
      )
    ) {
      split.set(key, slots);
    }
  }
  return (
    models: readonly string[],
    unit: string,
    period: number,
    at: number
  ) => {
    const [model] = models;
    if (!split.size || models.length !== 1 || model === undefined) {
      return;
    }
    const key = keyFor(model, unit, period);
    const slots = split.get(key);
    if (!slots) {
      return;
    }
    let from = Number.NEGATIVE_INFINITY;
    for (const slot of slots) {
      from = Math.max(from, opening(slot, at));
    }
    return { key, from };
  };
};

export const supply = (
  limits: FixedLimits | undefined,
  key: string,
  at: number,
  prior: number
) => {
  let total = 0;
  let renewed = 0;
  for (const slot of limits?.get(key) ?? []) {
    total += slot.limit;
    if (opening(slot, at) > prior) {
      renewed += slot.limit;
    }
  }
  return { total, renewed };
};

const week = 604_800_000;

const signatures = (route: RouteReading) => {
  const lasting: string[] = [];
  const short: string[] = [];
  for (const w of route.windows) {
    if (w.kind !== "quota" || w.shared) {
      continue;
    }
    const brief = w.cadence === "fixed" && w.periodMs !== null;
    (brief && w.periodMs < week ? short : lasting).push(
      JSON.stringify(
        w.cadence === "fixed"
          ? [w.unit, w.cadence, w.periodMs]
          : [w.unit, w.cadence, w.timeZone, w.limit, w.resetAt]
      )
    );
  }
  return {
    lasting: lasting.toSorted().join(" "),
    // An empty list differs from a plan that reports no limits at all.
    short: weeklyOnly(route) ? undefined : short.toSorted().join(" "),
  };
};

// Compare alternatives for one model only. Fixed allowances may differ
// in amount and phase. Calendar credits need the same cap and local
// boundary, even on days whose elapsed length changes with the clock.
// An account may lack the shorter limits altogether. Replay then keeps its
// own work on accounts like it.
export const comparableWindows = (routes: readonly RouteReading[]) => {
  const counters = new Set<string>();
  const plansByModel = new Map<string, ReturnType<typeof signatures>>();
  for (const route of routes) {
    if (route.billing !== "quota") {
      continue;
    }
    // Two simultaneous caps on one account are constraints on the
    // same work. Treating them as two accounts would invent credit.
    for (const w of route.windows) {
      if (w.kind !== "quota" || w.shared) {
        continue;
      }
      const id = JSON.stringify([
        route.account,
        route.model,
        w.unit,
        w.periodMs,
      ]);
      if (counters.has(id)) {
        return false;
      }
      counters.add(id);
    }
    const plan = signatures(route);
    const prior = plansByModel.get(route.model);
    if (
      prior &&
      (prior.lasting !== plan.lasting ||
        (prior.short !== undefined &&
          plan.short !== undefined &&
          prior.short !== plan.short))
    ) {
      return false;
    }
    if (prior?.short === undefined) {
      plansByModel.set(route.model, plan);
    }
  }
  return true;
};
