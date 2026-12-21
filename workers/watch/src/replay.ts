import { select, spendable } from "pool-routing";
import type { Snapshot, Window } from "pool-routing";

import type { BoundaryUsage } from "./boundary-usage.ts";
import { cycleStart, nextBoundary } from "./calendar.ts";
import {
  measurePeaks,
  reserveUnits,
  scaledBalance,
  usageOf,
  weeklyShortfall,
} from "./projection.ts";
import type {
  Balance,
  ProjectionProvider,
  ProjectionReplay,
  ProjectionReplayRequest,
} from "./projection.ts";
import { replayPosition, withPosition } from "./reading-order.ts";
import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  consistentScopes,
  observedInTime,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { fixedLimits } from "./window-capacity.ts";
import type { FixedLimits } from "./window-capacity.ts";

type ObservedWindow = WindowReading &
  Window & {
    readonly reserved: number;
    readonly cadence: "fixed" | "calendar_day" | "calendar_month";
  };
type ObservedRoute = Omit<RouteReading, "windows"> & {
  readonly windows: readonly ObservedWindow[];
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

// A replay step references the verified route. Only materialize selector
// identities for the current minute, never a second copy of every route.
const forReplay = (route: RouteReading): route is ObservedRoute =>
  route.windows.length > 0 &&
  route.windows.every(known) &&
  (replayPosition(route) !== undefined ||
    !/^[a-f0-9]{64}$/u.test(route.account));

const selectorAccount = (route: ObservedRoute) => {
  const rank = replayPosition(route);
  return rank === undefined
    ? route.account
    : `q${String(rank).padStart(12, "0")}${JSON.stringify(route.model)}`;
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
const consumedAt = (
  boundary: BoundaryUsage | undefined,
  w: ObservedWindow,
  last: ObservedWindow,
  crossed: boolean
) =>
  boundary?.split.get(w.bucket)?.next ??
  (crossed ? w.limit : last.remaining) - w.remaining;

const workload = (
  before: Frame,
  after: Frame,
  boundary?: BoundaryUsage
): readonly Load[] | undefined => {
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
      const consumed = consumedAt(boundary, w, last, crossed);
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

const beforeRefill = (previous: Frame, boundary: BoundaryUsage): Step[] => {
  if (boundary.priorLoads.length === 0) {
    return [];
  }
  // Use the closing inventory and enrollment for the part of the load that
  // the opening counter proves preceded its refill.
  return [{ ...previous, at: boundary.at - 1, work: boundary.priorLoads }];
};
const indexedBoundaries = (periods: ProjectionProvider["periods"]) => {
  const boundaries = new Map<number, BoundaryUsage>();
  for (const period of periods) {
    for (const boundary of period.boundaries ?? []) {
      boundaries.set(boundary.observedAt, boundary);
    }
  }
  return boundaries;
};

// The first capture can already include work after a refill. Restore
// the new cycle and the proven part of a continuing balance spent
// since the opening. Both limits pay for the same work during replay.
const openingStep = (
  frame: Frame,
  from: number | undefined,
  boundary: BoundaryUsage | undefined
): Step | undefined => {
  if (from === undefined) {
    return { ...frame, work: [] };
  }
  if (boundary?.unplaceable === true) {
    return;
  }
  if (
    frame.routes.some((route) =>
      route.windows.some((w) => cycleStart(w) === undefined)
    )
  ) {
    return;
  }
  let spent = false;
  const routes = frame.routes.map((route) => {
    const restored = {
      ...route,
      windows: route.windows.map((window) => {
        const split = boundary?.split.get(window.bucket);
        if (split) {
          spent ||= split.next > 0;
          return { ...window, remaining: window.remaining + split.next };
        }
        const start = window.resetAt - window.periodMs;
        if (start < from || window.remaining >= window.limit) {
          return window;
        }
        spent = true;
        return { ...window, remaining: window.limit };
      }),
    };
    const rank = replayPosition(route);
    return rank === undefined ? restored : withPosition(restored, rank);
  });
  if (!spent) {
    return { ...frame, work: [] };
  }
  const opening = { ...frame, routes };
  const work = workload(opening, frame);
  return work && { ...opening, work };
};

const observed = (sample: RouteReading, minute: Reading) =>
  minute.unavailable !== true &&
  sample.unavailable !== true &&
  sample.connected &&
  observedInTime(sample, minute.at, minute.at, DEFAULT_MAX_SAMPLE_GAP_MS);

const timeline = (
  history: readonly Reading[],
  provider: string,
  enrollmentAt: (at: number) => number,
  periods: ProjectionProvider["periods"] = [],
  openingAt?: number
) => {
  const boundaries = indexedBoundaries(periods);
  const steps: Step[] = [];
  let previous: Frame | undefined;
  for (const minute of history) {
    const routes: ObservedRoute[] = [];
    for (const sample of minute.routes) {
      if (sample.provider !== provider) {
        continue;
      }
      if (!forReplay(sample) || !observed(sample, minute)) {
        return;
      }
      routes.push(sample);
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
      if (
        frame.at <= previous.at ||
        frame.at - previous.at >= DEFAULT_MAX_SAMPLE_GAP_MS
      ) {
        return;
      }
      const boundary = boundaries.get(frame.at);
      if (boundary) {
        steps.push(...beforeRefill(previous, boundary));
      }
      const work = workload(previous, frame, boundary);
      if (!work) {
        return;
      }
      steps.push({ ...frame, work });
    } else {
      const first = openingStep(frame, openingAt, boundaries.get(frame.at));
      if (!first) {
        return;
      }
      steps.push(first);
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
    aliases: [],
    restriction: null,
    account: selectorAccount(route),
  }));
  if (!template) {
    return inventory;
  }
  for (let i = accounts.size; i < count; i += 1) {
    for (const route of template) {
      inventory.push({
        ...route,
        aliases: [],
        restriction: null,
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
      return { at: step.at, indivisible: false };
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
        return { at: step.at, indivisible: false };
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
          maxAgeMs: DEFAULT_MAX_SAMPLE_GAP_MS,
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
          // More copies cannot split a load that exceeds every full
          // eligible route even before reservations and other work.
          const indivisible = matching.every((route) =>
            route.windows.some(
              (w) =>
                (estimate[w.unit] ?? 0) >
                (w.limit - reserveUnits(w.limit, request.reserve)) *
                  step.enrolled
            )
          );
          const shared =
            routes.length > 0 &&
            routes.every((route) =>
              route.windows.some(
                (w) =>
                  w.shared &&
                  spendable(route.provider, w, { charges, streams: [] }) <
                    (estimate[w.unit] ?? 0)
              )
            );
          // Observed occupancy precedes replay. A template for another
          // model cannot free an already occupied stream.
          const saturated =
            matching.every((route) => route.streams >= route.maxStreams) &&
            !step.routes.some(
              (r) => r.account === reference && r.model === load.model
            );
          return { at: step.at, indivisible, shared, saturated };
        }
        if (coincident) {
          occupied.set(slot, (occupied.get(slot) ?? 0) + 1);
        }
        for (const w of selected.windows) {
          const b = balances.get(w.bucket);
          if (!b) {
            return { at: step.at, indivisible: false };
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
  enrollmentAt: (at: number) => number,
  periods: ProjectionProvider["periods"] = []
) => {
  if (periods.some((p) => p.resetsAmbiguous === true)) {
    return false;
  }
  const steps = timeline(readings, provider, enrollmentAt, periods);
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

const canExpand = (
  request: ProjectionReplayRequest,
  provider: ProjectionProvider,
  models: ReadonlySet<string>
) =>
  request.accountCount <= provider.paid ||
  (models.size > 0 &&
    provider.metered !== true &&
    (!request.sharedCapacity ||
      request.peaks.some((peak) => peak.shared === false)));

const peakShortfall = (
  request: ProjectionReplayRequest,
  provider: ProjectionProvider,
  templateModels: ReadonlySet<string>,
  template: FixedLimits
) => {
  const extra = request.accountCount - provider.paid;
  const measure = measurePeaks(
    provider,
    request.sharedCapacity,
    request.reserve,
    extra,
    template
  );
  let sharedMiss = false;
  let missingTemplate = !templateModels.size;
  let peakGap = 0;
  let bindingAt: number | null = null;
  for (const peak of request.peaks) {
    const shared = peak.shared ?? request.sharedCapacity;
    const matches =
      !peak.models || peak.models.some((model) => templateModels.has(model));
    const { gap, at } = measure(peak, peak.capacityPerAccount, matches);
    if (gap > 0) {
      sharedMiss ||= shared;
      missingTemplate ||= !matches;
    }
    if (gap > peakGap) {
      peakGap = gap;
      bindingAt = at;
    }
  }
  return { sharedMiss, missingTemplate, peakGap, bindingAt };
};

const replayFor =
  (coincident: boolean) =>
  (
    provider: ProjectionProvider,
    history: readonly Reading[],
    enrollmentAt: (at: number) => number,
    reference?: string,
    latest = history.at(-1),
    openingAt?: number
  ): ProjectionReplay | undefined => {
    const steps = timeline(
      history,
      provider.provider,
      enrollmentAt,
      provider.periods,
      openingAt
    );
    if (
      !steps ||
      provider.resetsAmbiguous ||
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
    const template = latest.routes.filter(
      (route) =>
        route.provider === provider.provider &&
        route.account === reference &&
        route.billing === "quota"
    );
    const templateModels = new Set(template.map((route) => route.model));
    const limits = fixedLimits(template);
    const cloned =
      reference === undefined
        ? undefined
        : provider.weeklyByAccount?.get(reference);
    return (request) => {
      if (!canExpand(request, provider, templateModels)) {
        return { feasible: false, weeklyGap: 0, peakGap: 0, bindingAt: null };
      }
      const weeklyGap =
        weeklyShortfall(
          usageOf(request),
          provider,
          request.reserve,
          provider,
          request.accountCount - provider.paid,
          cloned
        ) ?? 0;
      const { sharedMiss, missingTemplate, peakGap, bindingAt } = peakShortfall(
        request,
        provider,
        templateModels,
        limits
      );
      if (weeklyGap > 0 || peakGap > 0) {
        const result = { feasible: false, weeklyGap, peakGap, bindingAt };
        if (sharedMiss || (request.sharedCapacity && weeklyGap > 0)) {
          return { ...result, blocked: "shared" };
        }
        return missingTemplate ? { ...result, blocked: "template" } : result;
      }
      const failure = admits(steps, request, reference, coincident);
      const result = {
        feasible: !failure,
        weeklyGap,
        peakGap,
        bindingAt: failure?.at ?? null,
      };
      if (failure?.shared === true) {
        return { ...result, blocked: "shared" };
      }
      if (failure?.saturated === true) {
        return { ...result, blocked: "template" };
      }
      if (failure?.indivisible === true) {
        return { ...result, blocked: "indivisible" };
      }
      return failure && !templateModels.size
        ? { ...result, blocked: "template" }
        : result;
    };
  };

// Only the offline stress scenario holds each projected load until the
// next sample. The existing planner uses observed occupancy alone.
export const makeReplay = replayFor(false);
export const makeCoincidentReplay = replayFor(true);
