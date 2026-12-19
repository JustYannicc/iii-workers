import { select } from "pool-routing";
import type { Route, Snapshot, Window } from "pool-routing";

import { nextBoundary } from "./calendar.ts";
import {
  reserveGap,
  reserveUnits,
  scaledBalance,
  usageOf,
} from "./projection.ts";
import type {
  Balance,
  ProjectionProvider,
  ProjectionReplay,
  ProjectionReplayRequest,
} from "./projection.ts";
import { replayPosition } from "./reading-order.ts";
import { consistentScopes, observedInTime } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

type ObservedWindow = WindowReading &
  Window & {
    readonly reserved: number;
    readonly cadence: "fixed" | "calendar_day" | "calendar_month";
  };
type ObservedRoute = Omit<Route, "windows"> & {
  readonly windows: readonly ObservedWindow[];
  readonly streams: number;
  readonly selectorName?: string;
};
interface Frame {
  readonly at: number;
  readonly routes: readonly ObservedRoute[];
  readonly enrolled: number;
}
interface Load {
  readonly model: string;
  readonly amount: Readonly<Record<string, number>>;
}
interface Step extends Frame {
  readonly work: readonly Load[];
}

const known = (w: WindowReading): w is ObservedWindow =>
  w.cadence !== undefined &&
  w.limit !== null &&
  w.limit > 0 &&
  w.resetAt !== null &&
  w.periodMs !== null &&
  w.periodMs > 0 &&
  w.kind !== undefined &&
  (w.unit === "tokens" ||
    w.unit === "requests" ||
    w.unit === "micros" ||
    w.unit === "basis_points");

const forReplay = (route: RouteReading): ObservedRoute | undefined => {
  if (!route.windows.length || !route.windows.every(known)) {
    return;
  }
  const rank = replayPosition(route);
  if (rank === undefined && /^[a-f0-9]{64}$/u.test(route.account)) {
    return;
  }
  const order =
    rank === undefined
      ? {}
      : { selectorName: `q${String(rank).padStart(12, "0")}` };
  return {
    ...route,
    ...order,
    aliases: [],
    restriction: null,
    windows: route.windows,
  };
};

// A change to a shared balance cannot tell us which model spent it. Use an
// independent meter for each account and model, and decline ambiguous splits.
const expectedReset = (last: ObservedWindow, crossed: boolean) => {
  if (!crossed) {
    return last.resetAt;
  }
  return last.cadence === "fixed"
    ? last.resetAt + last.periodMs
    : nextBoundary(last.resetAt, last.cadence, last.timeZone);
};
const workload = (before: Frame, after: Frame): readonly Load[] | undefined => {
  const prior = new Map(
    before.routes.flatMap((route) =>
      route.windows.map((w) => [w.bucket, w] as const)
    )
  );
  const uses = new Map<string, number>();
  for (const route of after.routes) {
    for (const w of route.windows) {
      uses.set(w.bucket, (uses.get(w.bucket) ?? 0) + 1);
    }
  }
  const work: Load[] = [];
  for (const route of after.routes) {
    const amounts = new Map<string, number>();
    for (const w of route.windows) {
      const last = prior.get(w.bucket);
      if (
        !last ||
        last.limit !== w.limit ||
        last.cadence !== w.cadence ||
        last.timeZone !== w.timeZone ||
        last.unit !== w.unit
      ) {
        return;
      }
      const crossed = last.resetAt <= after.at;
      if (expectedReset(last, crossed) !== w.resetAt) {
        return;
      }
      const consumed = (crossed ? w.limit : last.remaining) - w.remaining;
      if (consumed < 0) {
        return;
      }
      if (uses.get(w.bucket) === 1) {
        amounts.set(w.unit, Math.max(amounts.get(w.unit) ?? 0, consumed));
      }
    }
    if (route.windows.some((w) => !amounts.has(w.unit))) {
      return;
    }
    const units = [...amounts.values()];
    if (units.every((n) => n === 0)) {
      continue;
    }
    if (units.some((n) => n === 0)) {
      return;
    }
    work.push({ model: route.model, amount: Object.fromEntries(amounts) });
  }
  return work;
};

const timeline = (
  history: readonly Reading[],
  provider: string,
  enrollmentAt: (at: number) => number
) => {
  const steps: Step[] = [];
  let previous: Frame | undefined;
  for (const minute of history) {
    const routes: ObservedRoute[] = [];
    for (const sample of minute.routes) {
      if (sample.provider !== provider) {
        continue;
      }
      const route = forReplay(sample);
      if (
        !route ||
        minute.unavailable === true ||
        sample.unavailable === true ||
        !sample.connected ||
        !observedInTime(sample, minute.at, minute.at, 120_000)
      ) {
        return;
      }
      routes.push(route);
    }
    const enrolled = enrollmentAt(minute.at);
    if (
      !consistentScopes(routes) ||
      !routes.length ||
      !Number.isSafeInteger(enrolled) ||
      enrolled <= 0
    ) {
      return;
    }
    const frame = { at: minute.at, enrolled, routes };
    if (previous) {
      if (frame.at <= previous.at || frame.at - previous.at >= 120_000) {
        return;
      }
      const work = workload(previous, frame);
      if (!work) {
        return;
      }
      steps.push({ ...frame, work });
    } else {
      steps.push({ ...frame, work: [] });
    }
    previous = frame;
  }
  return steps.length > 1 ? steps : undefined;
};

interface Credit extends Balance {
  resetAt: number;
}

// Use synthetic IDs in a disjoint namespace for new independent accounts.
// Keep provider-wide caps on the original bucket even on a new route.
const candidates = (
  step: Step,
  count: number,
  reference: string | undefined
) => {
  const accounts = Map.groupBy(step.routes, (r) => r.account);
  const template =
    reference === undefined ? undefined : accounts.get(reference);
  // Only the selector uses transient per-model positions. Keep aliases for
  // all history, template and window joins and keep generated IDs intact.
  const inventory = step.routes.map((route) => ({
    ...route,
    slot: JSON.stringify([route.provider, "observed", route.account]),
    account:
      route.selectorName === undefined
        ? route.account
        : route.selectorName + JSON.stringify(route.model),
  }));
  if (!template) {
    return inventory;
  }
  for (let i = accounts.size; i < count; i += 1) {
    for (const route of template) {
      inventory.push({
        ...route,
        slot: JSON.stringify([route.provider, "extra", i]),
        account: JSON.stringify(["extra", i]),
        streams: 0,
        windows: route.windows.map((w) =>
          w.shared
            ? w
            : {
                ...w,
                bucket: JSON.stringify(["extra", i, w.bucket]),
                remaining: w.limit,
                reserved: 0,
              }
        ),
      });
    }
  }
  return inventory;
};

const minuteSupply = (
  step: Step,
  count: number,
  balances: Map<string, Credit>,
  reserve: number,
  reference: string | undefined,
  coincident: boolean
) => {
  const inventory = candidates(step, count, reference);
  const charges = new Map<string, Snapshot["charges"][number]>();
  // Models can have different selector ranks for the same physical slot.
  // Start each step from its observed occupancy, once per slot.
  const occupied = new Map<string, number>();
  const slots = new Map<string, string>();
  for (const route of inventory) {
    const key = coincident ? route.slot : route.account;
    const prior = occupied.get(key);
    const named = slots.get(route.account);
    if (
      (coincident && prior !== undefined && prior !== route.streams) ||
      (named !== undefined && named !== key)
    ) {
      return;
    }
    occupied.set(key, route.streams);
    slots.set(route.account, key);
    for (const w of route.windows) {
      const balance = balances.get(w.bucket);
      if (!balance || balance.resetAt <= step.at) {
        const opening = balance ? w.limit : w.remaining;
        balances.set(w.bucket, {
          remaining: Math.max(0, opening - reserveUnits(w.limit, reserve)),
          enrolled: 1,
          resetAt: w.resetAt,
        });
      }
      if (w.reserved > 0) {
        charges.set(w.bucket, {
          provider: route.provider,
          bucket: w.bucket,
          amount: w.reserved * step.enrolled,
          metered: route.billing === "metered",
          unit: w.unit,
          settledAt: null,
          resetAt: w.resetAt,
        });
      }
    }
  }
  return {
    inventory,
    occupied,
    slots,
    charges: [...charges.values()],
  };
};

const admits = (
  steps: readonly Step[],
  request: Pick<ProjectionReplayRequest, "accountCount" | "reserve"> & {
    readonly headcount: number | null;
  },
  reference: string | undefined,
  coincident: boolean
) => {
  const balances = new Map<string, Credit>();
  for (const step of steps) {
    const supply = minuteSupply(
      step,
      request.accountCount,
      balances,
      request.reserve,
      reference,
      coincident
    );
    if (!supply) {
      return step.at;
    }
    const { inventory, occupied, slots, charges } = supply;
    for (const load of step.work) {
      const matching = inventory.filter((r) => r.model === load.model);
      // Scale both sides by enrollment so every fractional burst can pass
      // through the same integer selector without rounding up every minute.
      let members = request.headcount ?? step.enrolled;
      // An observed account-minute is a coincident burst. Replay each copy
      // against the balances left by earlier bursts, including this minute.
      if (!Number.isSafeInteger(members) || members > 10_000 * step.enrolled) {
        return step.at;
      }
      while (members > 0) {
        const share = Math.min(step.enrolled, members);
        const estimate = Object.fromEntries(
          Object.entries(load.amount).map(([unit, n]) => [unit, n * share])
        );
        const routes = matching.map((route) => ({
          ...route,
          windows: route.windows.map((w) => ({
            ...w,
            limit: w.limit * step.enrolled,
            remaining: scaledBalance(balances.get(w.bucket), step.enrolled),
          })),
        }));
        const selected = select({
          routes,
          estimate,
          maxAgeMs: 120_000,
          now: step.at,
          snapshot: {
            charges,
            streams: matching.map(({ provider, account, slot }) => ({
              provider,
              account,
              count: occupied.get(coincident ? slot : account) ?? 0,
              retryAt: 0,
            })),
          },
        });
        const slot = selected && slots.get(selected.account);
        if (!selected || slot === undefined) {
          return step.at;
        }
        if (coincident) {
          occupied.set(slot, (occupied.get(slot) ?? 0) + 1);
        }
        for (const w of selected.windows) {
          const b = balances.get(w.bucket);
          if (!b) {
            return step.at;
          }
          b.remaining -= estimate[w.unit] ?? 0;
        }
        members -= share;
      }
    }
  }
  return null;
};

// Stress the loads at actual enrollment. A minute cannot establish the
// arrival times or duration of the underlying turns. An explicit count of
// several requests in a single load cannot validate them individually.
export const observedReplay = (
  readings: readonly Reading[],
  provider: string,
  enrollmentAt: (at: number) => number
) => {
  const steps = timeline(readings, provider, enrollmentAt);
  return (
    steps !== undefined &&
    !steps.some((step) =>
      step.work.some((load) => (load.amount.requests ?? 0) > 1)
    ) &&
    admits(
      steps,
      { accountCount: 0, reserve: 0, headcount: null },
      undefined,
      true
    ) === null
  );
};

// Historical demand cannot be assigned to a retired model or to a former
// plan with a different ceiling. Calendar lengths may change across resets.
export const routeKey = (route: RouteReading) =>
  JSON.stringify([
    route.account,
    route.model,
    route.billing,
    route.maxStreams,
    route.windows
      .map((w) =>
        JSON.stringify([
          w.bucket,
          w.shared,
          w.unit,
          w.kind,
          w.limit,
          w.cadence,
          w.cadence === "fixed" ? w.periodMs : null,
          w.timeZone,
        ])
      )
      .toSorted(),
  ]);

const currentRoutesCover = (
  steps: readonly Step[],
  provider: string,
  latest: Reading,
  reference: string | undefined
) => {
  const keys = new Set<string>();
  let expected = 0;
  for (const route of latest.routes) {
    if (route.provider !== provider) {
      continue;
    }
    keys.add(routeKey(route));
    if (route.account === reference) {
      expected += 1;
    }
  }

  // A cloned account must cover the complete current template in every
  // sample. Reuse the route keys and mark matches by step so duplicates
  // cannot stand in for a missing model.
  const matched = new Map<string, Step>();
  for (const step of steps) {
    let count = 0;
    for (const route of step.routes) {
      const key = routeKey(route);
      if (!keys.has(key)) {
        return false;
      }
      if (route.account === reference) {
        if (matched.get(key) === step) {
          return false;
        }
        matched.set(key, step);
        count += 1;
      }
    }
    if (count !== expected) {
      return false;
    }
  }
  return true;
};

const replayFor =
  (coincident: boolean) =>
  (
    provider: ProjectionProvider,
    history: readonly Reading[],
    enrollmentAt: (at: number) => number,
    reference?: string,
    latest = history.at(-1)
  ): ProjectionReplay | undefined => {
    const steps = timeline(history, provider.provider, enrollmentAt);
    const weekly = provider.weeklyCapacityPerAccount;
    if (
      !steps ||
      provider.unknownLimit ||
      !latest ||
      !currentRoutesCover(
        steps,
        provider.provider,
        latest,
        coincident ? reference : undefined
      )
    ) {
      return;
    }
    return (request) => {
      const adding = request.accountCount > provider.paid;
      if (adding && (reference === undefined || request.sharedCapacity)) {
        return { feasible: false, weeklyGap: 0, peakGap: 0, bindingAt: null };
      }
      const accounts = request.sharedCapacity ? 1 : request.accountCount;
      const weeklyGap =
        weekly === null
          ? 0
          : reserveGap(usageOf(request), weekly, accounts, request.reserve);
      let peakGap = 0;
      let bindingAt: number | null = null;
      for (const peak of request.peaks) {
        const gap = reserveGap(
          usageOf(peak),
          peak.capacityPerAccount,
          accounts,
          request.reserve
        );
        if (gap > peakGap) {
          peakGap = gap;
          bindingAt = peak.at;
        }
      }
      if (weeklyGap === 0 && peakGap === 0) {
        bindingAt = admits(steps, request, reference, coincident);
      }
      return {
        feasible: weeklyGap === 0 && peakGap === 0 && bindingAt === null,
        weeklyGap,
        peakGap,
        bindingAt,
      };
    };
  };

// Only the offline stress scenario holds each projected load until the
// next sample. The existing planner uses observed occupancy alone.
export const makeReplay = replayFor(false);
export const makeCoincidentReplay = replayFor(true);
