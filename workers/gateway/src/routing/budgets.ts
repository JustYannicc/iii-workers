// Static metered limits belong to the pool and provider. Account windows also
// bind the opaque slot. A grant may be revoked while its budget remains present.
import { DateTime, Option } from "effect";
import type { Route, Window } from "pool-routing";

import type { Hold, State } from "./store.ts";

type Debit = Hold["estimates"][number];

const identity = (account: string, w: Window) =>
  JSON.stringify([
    w.shared ? null : account,
    w.bucket,
    w.kind,
    w.unit,
    w.limit,
    w.cadence,
    w.timeZone,
    w.cadence === "fixed" ? w.periodMs : null,
  ]);

export const binding = (account: string, w: Window) => ({
  id: identity(account, w),
  periodMs: w.periodMs,
  timeZone: w.timeZone ?? "",
  cadence: w.cadence ?? "fixed",
});

/** A charge is held until the end of the period containing completion or
 * recovery, including when the original period has already rolled over. */
export const expires = ({ resetAt, meter }: Debit, now: number) => {
  if (!meter || now < resetAt) {
    return resetAt;
  }
  if (meter.cadence === "fixed") {
    return (
      resetAt +
      (Math.floor((now - resetAt) / meter.periodMs) + 1) * meter.periodMs
    );
  }
  const time = DateTime.makeZoned(now, { timeZone: meter.timeZone });
  if (Option.isNone(time)) {
    return Number.MAX_SAFE_INTEGER;
  }
  const end = DateTime.endOf(
    time.value,
    meter.cadence === "calendar_day" ? "day" : "month"
  );
  return DateTime.toEpochMillis(end) + 1;
};

export const validMeter = (route: Route) => {
  const shared = route.windows.filter((w) => w.shared);
  return (
    (route.quotaScope?.trim().length ?? 0) > 0 &&
    shared.some((w) => w.kind === "rate") &&
    shared.some((w) => w.kind === "spend" && w.unit === "micros") &&
    route.windows.every(
      (w) =>
        w.resetAt !== null &&
        w.cadence !== undefined &&
        w.timeZone !== undefined &&
        Option.isSome(DateTime.zoneMakeNamed(w.timeZone))
    )
  );
};

/** Check the full inventory before removing disconnected, restricted or
 * disabled routes. A deleted or modified charged slot blocks its provider. */
export const compatibleBudget = (
  state: State,
  inventory: readonly Route[],
  provider: string,
  now: number
) => {
  const limits = new Map<string, number>();
  for (const route of inventory) {
    if (route.provider === provider && route.billing === "metered") {
      for (const w of route.windows) {
        if (w.resetAt === null) {
          return false;
        }
        limits.set(identity(route.account, w), w.resetAt);
      }
    }
  }
  const compatible = (charge: Debit) => {
    if (!charge.meter) {
      return !charge.metered;
    }
    const reset = limits.get(charge.meter.id);
    return reset !== undefined && reset === expires(charge, now);
  };
  return (
    state.active.every(
      (h) => h.provider !== provider || h.estimates.every(compatible)
    ) &&
    state.settled.every(
      (c) => c.provider !== provider || c.resetAt <= now || compatible(c)
    )
  );
};

// Both scopes use the same four ceilings. Comparing slots to each other alone
// would miss a limit absent on every key, including the first key.
const required = [
  ["rpm", "requests", "rate", "fixed", "UTC"],
  ["tpm", "tokens", "rate", "fixed", "UTC"],
  ["rpd", "requests", "rate", "calendar_day", "America/Los_Angeles"],
  ["usd", "micros", "spend", "calendar_month", "UTC"],
] as const;

const aligned = (w: Window) => {
  if (
    !Number.isSafeInteger(w.limit) ||
    w.limit <= 0 ||
    w.remaining !== w.limit
  ) {
    return false;
  }
  if (w.cadence === "fixed") {
    return (
      w.periodMs === 60_000 &&
      w.resetAt === Math.floor(w.observedAt / 60_000) * 60_000 + 60_000
    );
  }
  const local = DateTime.makeZoned(w.observedAt, { timeZone: w.timeZone });
  if (Option.isNone(local)) {
    return false;
  }
  const part = w.cadence === "calendar_day" ? "day" : "month";
  return (
    w.resetAt ===
      DateTime.toEpochMillis(DateTime.endOf(local.value, part)) + 1 &&
    w.resetAt - w.periodMs ===
      DateTime.toEpochMillis(DateTime.startOf(local.value, part))
  );
};

export const completeMeter = (route: Route) =>
  route.windows.length === required.length * 2 &&
  validMeter(route) &&
  [false, true].every((shared) => {
    const prefix = shared ? "project" : `account:${route.account}`;
    return required.every(([suffix, unit, kind, cadence, zone]) =>
      route.windows.some(
        (w) =>
          w.shared === shared &&
          w.bucket === `${prefix}:${suffix}` &&
          w.kind === kind &&
          w.unit === unit &&
          w.cadence === cadence &&
          w.timeZone === zone &&
          aligned(w)
      )
    );
  });
