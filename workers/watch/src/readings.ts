import type { Unmeasured } from "health-contract/view";

import type { ClaudeWindow } from "./contracts.ts";

/** A single quota or spend limit as observed by the proxy. Times are UTC epoch milliseconds. */
export interface WindowReading {
  /** The provider's counter name when retained alongside the bucket alias. */
  readonly claudeWindow?: typeof ClaudeWindow.Type;
  /** Stable provider-side quota group. Shared groups use the same bucket on every route. */
  readonly bucket: string;
  readonly unit: string;
  readonly remaining: number;
  readonly limit: number | null;
  readonly periodMs: number | null;
  readonly resetAt: number | null;
  /** Reset schedule. Unknown schedules cannot produce a confident runway. */
  readonly cadence?: "fixed" | "calendar_day" | "calendar_month" | undefined;
  readonly timeZone?: string;
  readonly observedAt: number;
  /** Capacity already held for in-flight work. */
  readonly reserved: number;
  /** True when this balance applies to more than one account or route. */
  readonly shared: boolean;
  readonly kind?: "quota" | "rate" | "spend";
}

/** Independent route health and account inventory from the provider integration. */
export interface RouteReading {
  readonly hold?: { readonly kind: string; readonly occurrence?: string };
  readonly unavailableReason?: "writer_unconfirmed";
  readonly unavailable?: boolean;
  readonly provider: string;
  readonly account: string;
  readonly model: string;
  readonly connected: boolean;
  readonly healthy: boolean;
  /** Only in the plan's own readings: after a refusal the account takes no new
   * request in this minute. It counts as healthy there, unless it has taken
   * nothing for a day. */
  readonly waits?: true;
  readonly observedAt: number;
  readonly maxStreams: number;
  readonly streams: number;
  readonly billing: "quota" | "metered";
  readonly windows: readonly WindowReading[];
}

/** An administrator took this account out on purpose: out of capacity,
 * still paid for, and no alarm. Any other hold kind is never this. */
export const withdrawnByAdmin = (route: Pick<RouteReading, "hold">) =>
  route.hold?.kind === "admin_disconnected";

/** The hold of an account whose own usage answer said that use beyond its plan
 * is paid. The pool sends it nothing. Without such an answer in the same
 * minute the account is unread instead, so this never outlives the evidence. */
export const paidUsage = "paid_usage" as const;
export const outForPaidUsage = (route: Pick<RouteReading, "hold">) =>
  route.hold?.kind === paidUsage;

/** A failed capture carries no routes. Legacy captures have no cadence tag. */
export interface Reading {
  readonly regular?: boolean;
  readonly unmeasured?: typeof Unmeasured.Type;
  readonly unavailable?: boolean;
  readonly at: number;
  readonly routes: readonly RouteReading[];
}

// At this age a sample is stale, even if the poll itself just finished.
export const DEFAULT_MAX_SAMPLE_GAP_MS = 120_000;

/** A capture never stores a balance that old. Only the plan's bridge over a
 * missing minute carries one on, for up to two captures: 71 seconds for the
 * answer itself, which the proxy may hand out for 45, a minute for each capture
 * and 26 seconds if the last one ran late. */
export const LONGEST_CARRIED_MS = 2 * DEFAULT_MAX_SAMPLE_GAP_MS;

/** When the next capture has to be there: it follows after a minute, may start
 * five seconds late and run for 21. */
export const NEXT_CAPTURE_MS = 86_000;

/** Until when a plan that counts each limit needs an account's answer to hold.
 * The answer was current in its own capture, and no newer one can exist before
 * the next. Once that is overdue, the age of the answer counts again. */
export const answerThrough = (counted: boolean, at: number, through: number) =>
  counted && through - at < NEXT_CAPTURE_MS ? Math.min(at, through) : through;

// A recent poll does not make an old balance fresh.
export const observedInTime = (
  route: RouteReading,
  at: number,
  through: number,
  gap: number,
  balanceAt = through,
  balanceGap = gap
) => {
  const current = (timestamp: number, until: number, longest: number) =>
    timestamp <= at && until - timestamp < longest;
  return (
    at <= through &&
    current(route.observedAt, through, gap) &&
    route.windows.every(
      (w) =>
        current(w.observedAt, balanceAt, balanceGap) &&
        (w.resetAt === null || w.resetAt > balanceAt)
    )
  );
};

/** Until when a balance has to hold for planning, and how old it may be. A plan
 * that counts each limit needs the account and its terms now, but not its last
 * balance. A limit that refills before the next reading has its whole allowance
 * then, so its balance only has to be current in its own reading. */
export const planBalance = (
  counted: boolean,
  at: number,
  through: number,
  gap: number
) =>
  counted
    ? ([Math.min(at, through), LONGEST_CARRIED_MS] as const)
    : ([through, gap] as const);

const week = 604_800_000;
/** Every limit on this subscription lasts at least a week. Its readings
 * cannot tell what the same work would take from a five-hour limit. */
export const weeklyOnly = (
  route: Pick<RouteReading, "billing"> & {
    readonly windows: readonly Pick<WindowReading, "cadence" | "periodMs">[];
  }
) =>
  route.billing === "quota" &&
  route.windows.length > 0 &&
  route.windows.every(
    (w) => w.cadence === "fixed" && w.periodMs !== null && w.periodMs >= week
  );

// Unambiguous ownership is enough to count fresh, usable routes and to
// detect saturation. Sizing also needs to attribute demand across limits.
export const consistentOwnership = (routes: readonly RouteReading[]) => {
  const owners = new Map<string, string | null>();
  const billing = new Set(routes.map((route) => route.billing));
  if (billing.size > 1) {
    return false;
  }
  for (const route of routes) {
    // Bucket identities span models. A private balance belongs to one account.
    for (const w of route.windows) {
      const owner = w.shared ? null : route.account;
      const previous = owners.get(w.bucket);
      if (previous !== undefined && previous !== owner) {
        return false;
      }
      owners.set(w.bucket, owner);
    }
  }
  return true;
};

// Only one shared project per metered provider. Even a disconnected slot
// must name the same shared windows, so adding a key cannot add capacity.
// Subscription scopes can differ by model. Distinct shared buckets on
// alternative routes do not establish how much demand belongs to each.
export const consistentScopes = (routes: readonly RouteReading[]) => {
  const scopes = new Map<string, string>();
  if (!consistentOwnership(routes)) {
    return false;
  }
  for (const route of routes) {
    const metered = route.billing === "metered";
    // Separate shared subscription balances in the same denomination
    // cannot be attributed. A single metered project explicitly enforces
    // its minute and calendar rate limits on the same requests.
    const dimensions = route.windows.flatMap((w) =>
      w.shared
        ? [
            metered
              ? JSON.stringify([w.unit, w.kind, w.cadence, w.periodMs])
              : w.unit,
          ]
        : []
    );
    if (new Set(dimensions).size !== dimensions.length) {
      return false;
    }
    const scope = metered ? route.provider : route.model;
    const windows = route.windows
      .flatMap((w) =>
        w.shared
          ? [
              JSON.stringify([
                w.bucket,
                w.kind,
                w.unit,
                w.cadence,
                w.timeZone,
                w.periodMs,
                w.limit,
                w.resetAt,
                w.remaining,
                w.reserved,
              ]),
            ]
          : []
      )
      .toSorted();
    if (
      metered &&
      !route.windows.some(
        (w) => w.shared && w.kind === "spend" && w.unit === "micros"
      )
    ) {
      return false;
    }
    const signature = JSON.stringify(windows);
    const previous = scopes.get(scope);
    if (previous !== undefined && previous !== signature) {
      return false;
    }
    scopes.set(scope, signature);
  }
  return true;
};
