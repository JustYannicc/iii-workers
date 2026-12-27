// Provider observations and reservation arithmetic shared by dispatch and capacity replay.
import { limitsFor, resetLead, validUndatedLimits } from "./claude-windows.ts";

export interface Window {
  readonly bucket: string;
  readonly unit: "basis_points" | "tokens" | "requests" | "micros";
  readonly kind: "rate" | "spend" | "quota";
  readonly limit: number;
  readonly observedAt: number;
  /** Exact duration of the observed period. Only an explicit cadence supports forecasting. */
  readonly periodMs: number;
  readonly cadence?: "fixed" | "calendar_month" | "calendar_day" | undefined;
  readonly timeZone?: string | undefined;
  readonly remaining: number;
  /** Claude can report usage before supplying the first reset. */
  readonly resetAt: number | null;
  readonly shared: boolean;
}

export interface Scope {
  readonly organization: string;
  readonly workspace: string;
  readonly project: string;
  readonly product: string;
  readonly group: string;
  readonly expiresAt: number;
}

export interface Route {
  readonly provider: string;
  readonly account: string;
  readonly model: string;
  readonly aliases: readonly string[];
  readonly restriction: Scope | null;
  readonly inactive?: boolean | undefined;
  /** The proxy read an explicit null where the plan’s five-hour limit would be. */
  readonly noSession?: true | undefined;
  /** The proxy read proof that no weekly limit covers all models of this plan. */
  readonly noWeek?: true | undefined;
  readonly quotaScope?: string | undefined;
  readonly billing: "metered" | "quota";
  readonly connected: boolean;
  readonly healthy: boolean;
  readonly maxStreams: number;
  readonly observedAt: number;
  readonly windows: readonly Window[];
}

export interface Charge {
  readonly metered: boolean;
  readonly unit: Window["unit"];
  readonly provider: string;
  readonly bucket: string;
  readonly amount: number;
  readonly settledAt: number | null;
  readonly resetAt: number;
}

interface Streams {
  readonly provider: string;
  readonly account: string;
  readonly count: number;
  readonly retryAt: number;
}

export interface Snapshot {
  readonly charges: readonly Charge[];
  readonly streams: readonly Streams[];
}

export interface Selection {
  /** Already authorized for the same provider and canonical model. */
  readonly routes: readonly Route[];
  readonly now: number;
  readonly maxAgeMs: number;
  readonly estimate: Readonly<Record<string, number>>;
  /** What a request takes from this limit, if known better than the estimate.
   * It decides whether the request fits. Accounts rank as if every request
   * had booked the estimate, so that one nobody knows yet is not left out. */
  readonly cost?:
    | ((route: Route, window: Window) => number | undefined)
    | undefined;
  readonly snapshot: Snapshot;
  readonly pin?: string | undefined;
}

const positive = (n: number | undefined): n is number =>
  n !== undefined && Number.isSafeInteger(n) && n > 0;

const fresh = (
  at: number,
  { now, maxAgeMs }: Pick<Selection, "now" | "maxAgeMs">
) => positive(at) && at <= now && now - at <= maxAgeMs;

/** An outstanding turn may cross a reset. A later provider reading reconciles settled usage. */
export const spendable = (
  provider: string,
  window: Window,
  snapshot: Snapshot
) => {
  let { remaining } = window;
  for (const charge of snapshot.charges) {
    if (charge.provider !== provider || charge.bucket !== window.bucket) {
      continue;
    }
    if (charge.unit !== window.unit) {
      return 0;
    }
    // Local hard ceilings are not fresh provider balances. A poll cannot
    // replenish them. The period starts at the previous real reset boundary.
    let cutoff = window.observedAt;
    if (charge.metered) {
      if (window.resetAt === null) {
        return 0;
      }
      cutoff = window.resetAt - window.periodMs;
    }
    if (charge.settledAt === null || charge.settledAt >= cutoff) {
      remaining -= charge.amount;
    }
  }
  return Math.max(0, remaining);
};

/** A zero balance is a valid reading even though it cannot fund a turn. */
const validBalance = (
  window: Window,
  input: Pick<Selection, "now" | "maxAgeMs">
) =>
  window.bucket.length > 0 &&
  positive(window.limit) &&
  Number.isSafeInteger(window.remaining) &&
  window.remaining >= 0 &&
  window.remaining <= window.limit &&
  fresh(window.observedAt, input) &&
  positive(window.periodMs);

// An isolated counter cannot establish a plan with an undated limit.
const validWindowReading = (
  window: Window,
  input: Pick<Selection, "now" | "maxAgeMs">,
  lead: number
) =>
  validBalance(window, input) &&
  window.resetAt !== null &&
  positive(window.resetAt) &&
  window.resetAt > input.now &&
  window.resetAt - window.observedAt <= window.periodMs + lead;

export const validWindowReadings = (
  route: Route,
  input: Pick<Selection, "now" | "maxAgeMs">
) =>
  validUndatedLimits(route) &&
  route.windows.every((w) =>
    w.resetAt === null
      ? validBalance(w, input)
      : validWindowReading(w, input, resetLead(route))
  );

/** What to book for a request on one limit of an account. */
export const needed = (
  route: Route,
  window: Window,
  { cost, estimate }: Pick<Selection, "cost" | "estimate">
) => cost?.(route, window) ?? estimate[window.unit] ?? 0;

/** What answers still running have booked on a limit. */
const running = (route: Route, window: Window, { charges }: Snapshot) => {
  const open = charges.filter(
    (charge) =>
      charge.settledAt === null &&
      charge.provider === route.provider &&
      charge.bucket === window.bucket
  );
  return {
    count: open.length,
    booked: open.reduce((total, { amount }) => total + amount, 0),
  };
};

/** Whether a limit has room for one more request. A learned cost can be too low
 * for requests that just became bigger, and running ones show in no reading
 * yet. So where costs are learned, all of those must also fit at the full
 * estimate, unless the request is alone. */
export const hasRoom = (
  route: Route,
  window: Window,
  snapshot: Snapshot,
  demand: Pick<Selection, "cost" | "estimate">
) => {
  const learned = demand.cost?.(route, window);
  const units = demand.estimate[window.unit] ?? 0;
  if (spendable(route.provider, window, snapshot) < (learned ?? units)) {
    return false;
  }
  if (learned === undefined) {
    return true;
  }
  const { count } = running(route, window, snapshot);
  return count === 0 || window.remaining >= (count + 1) * units;
};

/** Ranks what fits only at its own cost behind everything else. */
const lastTier = 1e-9;

const rate = (route: Route, window: Window, input: Selection) => {
  const { estimate, now, snapshot } = input;
  const units = estimate[window.unit];
  if (!positive(units) || !hasRoom(route, window, snapshot, input)) {
    return 0;
  }
  const available = spendable(route.provider, window, snapshot);
  const open = running(route, window, snapshot);
  const settled = window.remaining - available - open.booked;
  // Score a clockless limit over its full duration. This does not date
  // the window or give it a future refill.
  const duration =
    window.resetAt === null ? window.periodMs : window.resetAt - now;
  // Rank as if every request had booked the estimate. Smaller bookings would
  // make an account look emptier the less is known about it. What only fits
  // at its own cost comes after everything else.
  const ranked =
    window.remaining -
    open.count * units -
    (settled * units) / needed(route, window, input);
  // Compare different units in estimated turns per minute.
  return (
    (ranked < units ? available * lastTier : ranked) /
    units /
    Math.max(1, duration / 60_000)
  );
};

const complete = ({ billing, windows }: Route) => {
  if (
    !windows.length ||
    new Set(windows.map((w) => w.bucket)).size !== windows.length
  ) {
    return false;
  }
  if (billing === "metered") {
    return (
      windows.some((w) => w.kind === "rate") &&
      windows.some((w) => w.kind === "spend" && w.unit === "micros")
    );
  }
  return billing === "quota" && windows.some((w) => w.kind === "quota");
};

const candidate = (route: Route, input: Selection) => {
  if (
    route.inactive === true ||
    !route.account ||
    !route.connected ||
    !route.healthy ||
    !fresh(route.observedAt, input) ||
    !positive(route.maxStreams) ||
    !complete(route) ||
    !validWindowReadings(route, input) ||
    // One empty limit is enough, whichever model it belongs to. The gateway
    // decides on its own whether another family's leaves a last resort.
    route.windows.some((w) => w.remaining === 0)
  ) {
    return;
  }
  const streams = input.snapshot.streams.find(
    (s) => s.provider === route.provider && s.account === route.account
  );
  const count = streams?.count ?? 0;
  if (count >= route.maxStreams || (streams?.retryAt ?? 0) > input.now) {
    return;
  }
  const score = Math.min(
    ...limitsFor(route, input.now).map((w) => rate(route, w, input))
  );
  return score > 0 ? { route, score, count } : undefined;
};

/** Bucket IDs must be stable even when the provider exposes multiple keys.
 * Reject an inconsistent inventory before filtering by model or entitlement. */
export const consistentBuckets = (routes: readonly Route[]) => {
  const observed = new Map<string, string>();
  const scopes = new Map<string, string>();
  for (const route of routes) {
    if (route.billing === "metered") {
      // Even a disconnected key belongs to the same dedicated project.
      const shared = route.windows
        .filter((w) => w.shared)
        .map((w) => w.bucket)
        .toSorted();
      const signature = JSON.stringify([route.quotaScope, shared]);
      const previous = scopes.get(route.provider);
      if (previous !== undefined && previous !== signature) {
        return false;
      }
      scopes.set(route.provider, signature);
    }
    for (const w of route.windows) {
      const key = JSON.stringify([route.provider, w.bucket]);
      const reading = JSON.stringify([
        route.billing,
        route.quotaScope,
        w.timeZone,
        w.shared,
        w.shared ? null : route.account,
        w.kind,
        w.unit,
        w.limit,
        w.periodMs,
        w.cadence,
        w.remaining,
        w.resetAt,
        route.billing === "quota" ? w.observedAt : null,
      ]);
      const previous = observed.get(key);
      if (previous !== undefined && previous !== reading) {
        return false;
      }
      observed.set(key, reading);
    }
  }
  return true;
};

/** A warm account wins within a single billing mode. Never fall back to paid traffic. */
export const select = (input: Selection): Route | undefined => {
  if (
    !consistentBuckets(input.routes) ||
    new Set(input.routes.map((r) => r.billing)).size > 1
  ) {
    return;
  }
  const choices = input.routes
    .map((route) => candidate(route, input))
    .filter((c) => c !== undefined);
  const warm = choices.find((c) => c.route.account === input.pin);
  if (warm) {
    return warm.route;
  }
  return choices.toSorted((a, b) => {
    if (a.route.billing === "quota" && a.score !== b.score) {
      return b.score - a.score;
    }
    return a.count - b.count || a.route.account.localeCompare(b.route.account);
  })[0]?.route;
};
