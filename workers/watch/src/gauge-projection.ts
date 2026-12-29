import { quotaReasons, severalRequests } from "health-contract/forecast-view";
import type { Gauge, Gauges } from "health-contract/gauges";

import { compactCapture } from "./capture-format.ts";
import { countsEachLimit } from "./codex-limits.ts";
import { currentCapacity, currentTrial } from "./projection.ts";
import type {
  BoundRun,
  ProjectionInput,
  ProjectionProvider,
  ProjectionReplay,
  ProjectionReplayResult,
} from "./projection.ts";
import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  LONGEST_CARRIED_MS,
  NEXT_CAPTURE_MS,
  observedInTime,
} from "./readings.ts";
import type { Reading, RouteReading } from "./readings.ts";
import { refusedShare } from "./refused-share.ts";
import { knownCycle } from "./subscription-cycle.ts";
import { isDisconnected, isUnread } from "./unread-accounts.ts";

interface Snapshot {
  readonly request: ProjectionInput;
  readonly speed?: ((provider: string) => number | undefined) | undefined;
  readonly verify: ProjectionReplay;
  readonly inventoryNow: Reading | undefined;
  readonly now: number;
}

// Test the actual inventory. A smaller reserve can change route selection,
// so a binary search over the selector could miss a feasible higher share.
// Weekly and reset gaps stop a trial before the expensive minute replay.
const headroom = (test: (held: number) => ProjectionReplayResult) => {
  let binding: ProjectionReplayResult | undefined;
  for (let points = 100; points >= 0; points -= 1) {
    const trial = test(points / 100);
    if (trial.feasible) {
      return { sparePercent: points, binding };
    }
    binding = trial;
  }
  return { sparePercent: 0, binding };
};

const constraint = (binding: ProjectionReplayResult | undefined) => {
  if (!binding) {
    return { bound: null, window: null, bindingAt: null };
  }
  if (binding.weeklyGap > 0) {
    return { bound: "weekly", window: "week", bindingAt: null } as const;
  }
  if (binding.limitingWeek === "fable") {
    return {
      bound: "pre_reset",
      window: "fable",
      bindingAt: binding.bindingAt,
    } as const;
  }
  // Never send a raw window name. It can identify the underlying account.
  return {
    bound: "pre_reset",
    window: binding.peakGap > 0 ? "reset" : "minute",
    bindingAt: binding.bindingAt,
  } as const;
};

// Explain an incomplete capture without dropping any account from replay.
// Each slot may have several models. Omit the counts if a slot cannot
// be classified.
const missingAccounts = (
  capture: Reading,
  unsupported: number,
  routes: readonly RouteReading[],
  now: number
) => {
  if (
    capture.regular !== true ||
    capture.unavailable === true ||
    capture.at > now ||
    now - capture.at >= DEFAULT_MAX_SAMPLE_GAP_MS
  ) {
    return;
  }
  let measured = 0;
  let disconnected = 0;
  let unknown = 0;
  for (const models of Map.groupBy(routes, (route) => route.account).values()) {
    if (isUnread(models)) {
      unknown += 1;
    } else if (isDisconnected(models)) {
      disconnected += 1;
    } else if (
      models.every(
        (r) =>
          r.unavailable !== true &&
          r.connected &&
          r.windows.length > 0 &&
          observedInTime(
            r,
            capture.at,
            capture.at,
            DEFAULT_MAX_SAMPLE_GAP_MS,
            capture.at,
            LONGEST_CARRIED_MS
          ) &&
          r.windows.every(
            (w) =>
              knownCycle(r, w) && w.limit !== null && w.remaining <= w.limit
          )
      )
    ) {
      measured += 1;
    } else {
      return;
    }
  }
  if (unsupported + unknown + disconnected === 0) {
    return;
  }
  return {
    measured,
    ...(disconnected > 0 && { disconnected }),
    ...(unsupported > 0 && { unsupported }),
    unknown,
  };
};

export const observation = (
  { inventoryNow, now }: Pick<Snapshot, "inventoryNow" | "now">,
  provider: string,
  unread?: ReadonlySet<string>
): Gauge | { observedAt: number; expiresAt: number } => {
  if (!inventoryNow) {
    return { provider, state: "waiting", observedAt: null };
  }
  const all = inventoryNow.routes.filter((r) => r.provider === provider);
  const routes = all.filter((r) => unread?.has(r.account) !== true);
  // Named Claude counters can be measured on a healthy sibling route.
  // The planner separately verifies the full shared layout and eligibility.
  const counted = countsEachLimit(provider, inventoryNow);
  const active =
    counted && compactCapture(inventoryNow)
      ? new Set(routes.filter((r) => r.healthy).map((r) => r.account))
      : undefined;
  const unsupported =
    inventoryNow.unmeasured?.find((row) => row.provider === provider)?.slots ??
    0;
  if (
    unsupported > 0 ||
    inventoryNow.unavailable === true ||
    !routes.length ||
    routes.some(
      (r) =>
        r.unavailable === true ||
        !r.connected ||
        (!r.healthy && active?.has(r.account) !== true) ||
        !r.windows.length
    )
  ) {
    const accounts = missingAccounts(inventoryNow, unsupported, all, now);
    return accounts
      ? {
          provider,
          state: "unavailable",
          observedAt: inventoryNow.at,
          accounts,
        }
      : { provider, state: "unavailable", observedAt: null };
  }
  const windows = routes.flatMap((route) => route.windows);
  // Such a plan takes no balance from this reading, only the account.
  const times = (counted ? routes : [...routes, ...windows]).map(
    (row) => row.observedAt
  );
  const observedAt = Math.min(...times);
  const expiresAt = Math.min(
    Math.max(
      observedAt + DEFAULT_MAX_SAMPLE_GAP_MS,
      counted ? inventoryNow.at + NEXT_CAPTURE_MS : 0
    ),
    // A limit that refills in between has its whole allowance then.
    ...(counted ? [] : windows.flatMap((row) => row.resetAt ?? []))
  );
  const unavailable = { provider, state: "unavailable", observedAt } as const;
  if (inventoryNow.at > now || times.some((time) => time > inventoryNow.at)) {
    return unavailable;
  }
  if (now >= expiresAt) {
    return { provider, state: "stale", observedAt };
  }
  const longest = counted ? LONGEST_CARRIED_MS : DEFAULT_MAX_SAMPLE_GAP_MS;
  // A recent poll can still report an impossible reset or balance.
  // Such a route cannot supply the inventory used for the projection.
  if (
    routes.some((r) =>
      r.windows.some(
        (w) =>
          !knownCycle(r, w) ||
          (w.resetAt !== null && w.resetAt <= inventoryNow.at) ||
          w.observedAt > inventoryNow.at ||
          inventoryNow.at - w.observedAt >= longest ||
          w.limit === null ||
          w.remaining > w.limit
      )
    )
  ) {
    return unavailable;
  }
  return { observedAt, expiresAt };
};

const projectedShare = (
  capacity: Extract<ReturnType<typeof currentCapacity>, { additional: number }>,
  reserve: number
) => {
  const { sparePercent, binding } = headroom(capacity.test);
  // Report complete points for both shares. A fractional policy can
  // still fail at the same displayed point. Keep its exact decision.
  const below = capacity.additional > 0;
  const reservePercent = Math.floor(reserve * 100 + Number.EPSILON * 100);
  if (
    (below && sparePercent > reservePercent) ||
    (!below && sparePercent < reservePercent) ||
    capacity.additionalAtZero > capacity.additional ||
    (capacity.additionalAtZero > 0 && sparePercent !== 0)
  ) {
    return;
  }
  const distancePoints = Math.abs(sparePercent - reservePercent);
  const covered = sparePercent > reservePercent ? "above" : "at";
  const relation = below ? "below" : covered;
  return {
    sparePercent,
    reservePercent,
    distancePoints,
    relation,
    additional: capacity.additional,
    additionalAtZero: capacity.additionalAtZero,
    ...constraint(binding),
  } as const;
};

/** The dial's search alone. It names no number of accounts, only whether some
 * are missing for the reserve, or even without one. */
const trialShare = (
  source: ProjectionProvider,
  enrolled: number,
  { request: { reserve }, verify }: Pick<Snapshot, "request" | "verify">
) => {
  const test = currentTrial(source, enrolled, reserve, verify);
  if (!test) {
    return;
  }
  const { sparePercent, binding } = headroom(test);
  const reservePercent = Math.floor(reserve * 100 + Number.EPSILON * 100);
  const below = sparePercent < reservePercent;
  const covered = sparePercent > reservePercent ? "above" : "at";
  return {
    sparePercent,
    reservePercent,
    distancePoints: Math.abs(sparePercent - reservePercent),
    relation: below ? "below" : covered,
    additional: Number(below),
    additionalAtZero: Number(sparePercent === 0 && !test(0).feasible),
    ...constraint(binding),
    largeRequests: true,
  } as const;
};

// The dial has to be this far above the reserve again before a warning ends.
const clearlyAbove = 0.03;

/** Whether the dial of a pool with large requests is below the reserve, or not yet
 * clearly above it. Only where the readings show how its periods begin: any other
 * dial is too careful to warn by. */
export const reserveByDial = (
  request: Pick<Snapshot["request"], "enrolled" | "reserve">,
  source: ProjectionProvider,
  verify: Snapshot["verify"]
) => {
  const { enrolled, reserve } = request;
  const test =
    enrolled !== null &&
    source.largeRequests === true &&
    source.periodsKnown === true
      ? currentTrial(source, enrolled, reserve, verify)
      : undefined;
  if (!test) {
    return { below: false, near: false };
  }
  const { sparePercent } = headroom(test);
  const kept = Math.floor(reserve * 100 + Number.EPSILON * 100);
  return {
    below: sparePercent < kept,
    near: sparePercent < kept + clearlyAbove * 100,
  };
};

const shareFor = (
  { request, verify }: Pick<Snapshot, "request" | "verify">,
  source: ProjectionProvider,
  enrolled: number
) => {
  if (source.blockedWorkUnquantified) {
    return refusedShare(source, enrolled, request.reserve);
  }
  if (source.largeRequests) {
    return trialShare(source, enrolled, { request, verify });
  }
  const capacity = currentCapacity(source, enrolled, request.reserve, verify);
  return capacity?.reason === undefined
    ? capacity && projectedShare(capacity, request.reserve)
    : { reason: capacity.reason };
};

// The strictest of the runs. A missing week can only have used more.
const boundShare = (
  request: ProjectionInput,
  runs: readonly BoundRun[],
  enrolled: number
) => {
  const shares = runs.flatMap(({ provider, replay }) => {
    const share = shareFor({ request, verify: replay }, provider, enrolled);
    return share && "sparePercent" in share ? share : [];
  });
  const [strictest] = shares.toSorted(
    (a, b) => a.sparePercent - b.sparePercent || b.additional - a.additional
  );
  return (
    strictest && {
      ...strictest,
      additional: Math.max(...shares.map((share) => share.additional)),
      additionalAtZero: Math.max(
        ...shares.map((share) => share.additionalAtZero)
      ),
      upperBound: true as const,
    }
  );
};

const shareOf = (
  snapshot: Snapshot,
  source: ProjectionProvider,
  enrolled: number
) =>
  source.runs
    ? boundShare(snapshot.request, source.runs, enrolled)
    : shareFor(snapshot, source, enrolled);

// Every account is read and healthy, but for those a bound leaves out.
const countedAccounts = (source: ProjectionProvider) => {
  const { healthy, paid, stale, sharedCapacity } = source;
  const unknown = source.unread?.size ?? 0;
  if (stale || paid !== healthy + unknown || healthy === 0) {
    return;
  }
  return {
    subscriptions: sharedCapacity ? 1 : healthy,
    ...(unknown > 0 && { accounts: { measured: healthy, unknown } }),
  };
};

const gauge = (snapshot: Snapshot, source: ProjectionProvider): Gauge => {
  const { request } = snapshot;
  const { provider } = source;
  const reading = observation(snapshot, provider, source.unread);
  if ("state" in reading) {
    return reading;
  }
  const { observedAt, expiresAt } = reading;
  const unavailable = { provider, state: "unavailable", observedAt } as const;
  const accounts = countedAccounts(source);
  if (!accounts) {
    return unavailable;
  }
  if (source.unavailableReason !== undefined) {
    return { ...unavailable, reason: source.unavailableReason };
  }
  const periods =
    source.runs?.flatMap((run) => run.provider.periods) ?? source.periods;
  const complete = periods.filter((week) => week.complete).length;
  const weeks = source.runs
    ? new Set(source.runs.flatMap((run) => run.weeks)).size
    : complete;
  if (weeks < 2) {
    return { provider, state: "learning", observedAt };
  }
  if (
    request.enrolled === null ||
    request.enrolled <= 0 ||
    source.metered === true ||
    periods.length !== complete
  ) {
    return unavailable;
  }
  const share = shareOf(snapshot, source, request.enrolled);
  if (!share || !("sparePercent" in share)) {
    return { ...unavailable, ...share };
  }
  const speed = request.enrolled >= 3 ? snapshot.speed?.(provider) : undefined;
  return {
    provider,
    observedAt,
    expiresAt,
    ...(speed !== undefined && { speed }),
    ...accounts,
    state: weeks === 4 ? "ready" : "limited",
    weeks,
    ...share,
    // With an account disconnected there is no dial at all.
    ...(source.runs && source.cause && { gap: true as const }),
  };
};

export const gaugeView = (snapshot: Snapshot): Gauges => ({
  providers: snapshot.request.providers.map((source) => {
    const { apart, outgrown, provider } = source;
    const row = gauge(snapshot, source);
    if (apart !== undefined && outgrown === true && "sparePercent" in row) {
      const { observedAt } = row;
      const reason = quotaReasons.grown;
      return { apart, observedAt, provider, reason, state: "unavailable" };
    }
    return apart !== undefined &&
      ("sparePercent" in row || row.state === "unavailable")
      ? { ...row, apart }
      : row;
  }),
});

// A projection can age out during replay or in the open dashboard. Which use fits
// on no account is about closed weeks, and stays.
export const freshGauges = (view: Gauges, now: number): Gauges => ({
  ...view,
  providers: view.providers.map((row) =>
    ("expiresAt" in row && now >= row.expiresAt) ||
    (row.state === "unavailable" &&
      (row.accounts !== undefined || row.reason !== undefined) &&
      row.reason !== severalRequests &&
      row.observedAt !== null &&
      now - row.observedAt >= DEFAULT_MAX_SAMPLE_GAP_MS)
      ? { provider: row.provider, state: "stale", observedAt: row.observedAt }
      : row
  ),
});
