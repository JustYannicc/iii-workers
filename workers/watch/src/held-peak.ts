import { nextBoundary } from "./calendar.ts";
import type { ProviderPeriod } from "./history.ts";
import { measurePeaks, openingCredit, uncoveredDemand } from "./projection.ts";
import type { ProjectionPeak } from "./projection.ts";
import type { WindowReading, RouteReading } from "./readings.ts";
import { groupFixed } from "./window-capacity.ts";

// Start from each real balance. A deficit on one account cannot consume
// the opening credit of a different account or count as new demand.
const openingGap = (
  routes: readonly RouteReading[],
  peak: ProjectionPeak,
  reserve: number
) => {
  const owners = new Set<string>();
  const credits = new Map<string, ReturnType<typeof openingCredit>>();
  for (const route of routes) {
    if (peak.models?.includes(route.model) !== true) {
      continue;
    }
    for (const w of route.windows) {
      if (
        w.kind !== "quota" ||
        w.limit === null ||
        w.limit !== peak.capacityPerAccount ||
        w.resetAt === null ||
        w.periodMs === null ||
        w.resetAt !== peak.cycleEnd ||
        w.resetAt - w.periodMs !== peak.at ||
        w.shared !== peak.shared ||
        (w.shared && w.bucket !== peak.window)
      ) {
        continue;
      }
      if (!w.shared && owners.has(route.account) && !credits.has(w.bucket)) {
        return;
      }
      owners.add(route.account);
      credits.set(w.bucket, openingCredit(w.limit, w.remaining, reserve));
    }
  }
  if (!credits.size) {
    return;
  }
  return uncoveredDemand(peak, credits.values());
};

// Spend the earliest expiring credits first for the aggregate bound.
// Each refill replaces only its own slot, even after idle intervals.
const staggered = (routes: readonly RouteReading[], reserve: number) => {
  const groups = groupFixed(routes, (slot, remaining) => ({
    ...slot,
    credit: openingCredit(slot.limit, remaining, reserve),
  }));
  return (key: string, peak: ProjectionPeak) => {
    const slots = groups.get(key);
    if (!slots || slots.length === 0) {
      return;
    }
    for (const slot of slots) {
      if (slot.resetAt <= peak.at) {
        slot.resetAt +=
          slot.periodMs *
          (1 + Math.floor((peak.at - slot.resetAt) / slot.periodMs));
        slot.credit = openingCredit(slot.limit, slot.limit, reserve);
      }
    }
    return uncoveredDemand(
      peak,
      slots.toSorted((a, b) => a.resetAt - b.resetAt).map((slot) => slot.credit)
    );
  };
};

export const heldPeakGap = (
  period: ProviderPeriod,
  provider: string,
  reserve: number
) => {
  const [first] = period.readings;
  if (!first || first.at !== period.from || period.incomparable === true) {
    return;
  }
  const routes = first.routes.filter((r) => r.provider === provider);
  if (
    routes.some((route) =>
      route.windows.some(
        (w) =>
          w.resetAt === null ||
          w.periodMs === null ||
          w.observedAt < w.resetAt - w.periodMs
      )
    )
  ) {
    return;
  }
  const split = staggered(routes, reserve);
  const measure = measurePeaks(period, false, reserve);
  let highest = 0;
  for (const peak of period.peaks) {
    if (peak.capacityPerAccount === null) {
      return;
    }
    if (peak.demand === 0) {
      continue;
    }
    let gap: number | undefined;
    if (peak.pool !== undefined) {
      gap = split(peak.pool, peak);
    } else if (peak.at < period.from && routes[0]?.billing === "quota") {
      gap = openingGap(routes, peak, reserve);
    } else {
      ({ gap } = measure(peak, peak.capacityPerAccount));
    }
    if (gap === undefined) {
      return;
    }
    highest = Math.max(highest, gap);
  }
  return highest;
};
// The first observation must continue the old balance or start a
// verified new cycle. A debit across this boundary cannot be attributed.
export const openingBalance = (window: WindowReading, from: number) => {
  const { resetAt, cadence, periodMs, limit } = window;
  if (resetAt === null || limit === null || !cadence || periodMs === null) {
    return;
  }
  if (resetAt > from) {
    return { resetAt, remaining: window.remaining };
  }
  const next =
    cadence === "fixed"
      ? resetAt + periodMs
      : nextBoundary(resetAt, cadence, window.timeZone);
  return { resetAt: next, remaining: limit };
};
