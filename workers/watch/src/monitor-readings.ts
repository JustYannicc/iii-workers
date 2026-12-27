import type { RecordedMinute } from "./contracts.ts";
import { betweenPeriods } from "./ended-limits.ts";
import type { Refilled } from "./ended-limits.ts";
import { forecastWindows } from "./forecast-size.ts";
import { coversMetered } from "./metered-coverage.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, observedInTime } from "./readings.ts";
import type { RouteReading } from "./readings.ts";
import type { Status } from "./report.ts";
import { forecast, staysShort } from "./runway.ts";
import { inventoryAt } from "./scheduled-inventory.ts";
import type {
  MonitorInventory,
  InventoryInput,
} from "./scheduled-inventory.ts";
import { planningWarning } from "./stored-reading.ts";

// Keys declare which providers require independent evidence. A missing
// declaration for a required provider is represented by a null value.
export type { MonitorInventory } from "./scheduled-inventory.ts";

const recoveryEvidence = (
  current: typeof RecordedMinute.Type | undefined,
  expected?: MonitorInventory
): { readonly current?: typeof RecordedMinute.Type } =>
  current && expected && expected.size > 0 ? { current } : {};

// A fresh regular capture can clear a readings alarm before the burn
// history is complete. A counter may age out or reset during the check.
export const unverifiedReadings = (
  current: typeof RecordedMinute.Type | undefined,
  input: InventoryInput | undefined,
  now: number
) => {
  const expected = inventoryAt(input, current ? [current] : [], now);
  const missing = new Set<string>();
  for (const [provider, declaration] of expected ?? []) {
    if (
      current?.regular !== true ||
      !coversMetered(provider, [current], declaration) ||
      current.routes.some(
        (route) =>
          route.provider === provider &&
          !observedInTime(route, current.at, now, DEFAULT_MAX_SAMPLE_GAP_MS)
      )
    ) {
      missing.add(provider);
    }
  }
  return missing;
};

// Two fresh readings can still skip a scheduled capture.
// Check each UTC minute of the burn interval through the latest regular
// capture. Multiple readings in one minute cannot replace a missing one.
const regularHour = (rows: readonly (typeof RecordedMinute.Type)[]) => {
  const end = rows.at(-1);
  if (!end) {
    return false;
  }
  const minute = 60_000;
  const last = Math.floor(end.at / minute);
  const observed = new Set(rows.map((row) => Math.floor(row.at / minute)));
  for (let age = 0; age <= 60; age += 1) {
    if (!observed.has(last - age)) {
      return false;
    }
  }
  return true;
};

const serves = (route: RouteReading) =>
  route.connected &&
  route.healthy &&
  route.windows.length > 0 &&
  route.windows.every((window) => window.remaining > 0);

// A missing writer answer, or a renewal under way, withholds the last balance.
// It cannot itself prove a provider outage. Still alarm if this capture stops
// arriving. A writer that says nothing excuses everyone. One renewal excuses
// its own account, while another of that provider can serve and none is
// unavailable without an excuse. An account between two periods needs none.
const excuses = (
  latest: typeof RecordedMinute.Type | undefined,
  now: number,
  between: ReadonlyMap<string, ReadonlyMap<string, Refilled>>
) => {
  const routes: readonly RouteReading[] = latest?.routes ?? [];
  const excused = (route: RouteReading) =>
    route.unavailableReason === "writer_unconfirmed" &&
    latest !== undefined &&
    observedInTime(route, latest.at, now, DEFAULT_MAX_SAMPLE_GAP_MS);
  const subscriptions = routes.filter((route) => route.billing === "quota");
  const writerSilent = subscriptions.length > 0 && subscriptions.every(excused);
  const unconfirmed = new Set<string>();
  for (const [provider, group] of Map.groupBy(routes, (r) => r.provider)) {
    const refilled = (route: RouteReading) =>
      between.get(provider)?.get(route.account);
    if (
      group.some(excused) &&
      group.every(
        (route) =>
          route.unavailable !== true ||
          excused(route) ||
          refilled(route) !== undefined
      ) &&
      (writerSilent ||
        group.some((r) => serves(r) || refilled(r)?.hasBalance === true))
    ) {
      unconfirmed.add(provider);
    }
  }
  return { unconfirmed, writerSilent };
};

export const monitorReadings = (
  samples: readonly (typeof RecordedMinute.Type)[],
  now: number,
  input?: InventoryInput,
  incidents: Status["incidents"] = [],
  checkedAt = now
) => {
  const scheduled = samples.filter((sample) => sample.regular === true);
  const expected = inventoryAt(input, scheduled, checkedAt);
  const complete = expected !== undefined && regularHour(scheduled);
  const history =
    scheduled.length > 0
      ? scheduled
      : samples.filter((sample) => sample.regular === undefined);
  const latest = history.at(-1);
  const providers = new Set(latest?.routes.map((route) => route.provider));
  const short = new Set<string>();
  const between = new Map(
    [...providers].flatMap((provider) => {
      const accounts = betweenPeriods(provider, history, now);
      return accounts.size > 0 ? [[provider, accounts] as const] : [];
    })
  );
  const state: Status = {
    asOf: latest?.at ?? null,
    incidents,
    providers: [...providers].map((provider) => {
      // Legacy samples have no positive cadence evidence. Keep the old
      // fallback only for providers outside the declared scope.
      const declaration = complete ? (expected?.get(provider) ?? null) : null;
      const row =
        expected?.has(provider) === true
          ? forecast(provider, scheduled, checkedAt, declaration)
          : forecast(provider, history, now);
      if (staysShort(provider, history, now)) {
        short.add(provider);
      }
      const {
        deficit,
        exhaustionAt,
        healthy,
        nextResetAt,
        paid,
        state: health,
        unit,
        withdrawn,
      } = row;
      const shown = {
        deficit,
        exhaustionAt,
        healthy,
        nextResetAt,
        paid,
        provider,
        state: health,
        unit,
      };
      return withdrawn === undefined ? shown : { ...shown, withdrawn };
    }),
  };
  // Missing evidence confirms neither a disconnect nor a recovery.
  const routes =
    latest?.routes.filter((route) => route.unavailable !== true) ?? [];
  const { unconfirmed, writerSilent } = excuses(latest, now, between);
  const warning = planningWarning(latest);
  return {
    between: new Set(between.keys()),
    short,
    unconfirmed,
    writerSilent,
    planningWarning: warning,
    planningInventory: {
      capture: latest?.at ?? null,
      storage: warning !== null,
      windows: latest ? forecastWindows(latest) : 0,
      complete:
        latest?.regular === true &&
        latest.routes.length > 0 &&
        latest.unavailable !== true &&
        // Unsupported slots never enter replay. A measured route missing
        // its counters can make that same replay artificially cheap.
        latest.routes.every(
          (r) =>
            r.unavailable !== true &&
            r.windows.length > 0 &&
            observedInTime(r, latest.at, checkedAt, DEFAULT_MAX_SAMPLE_GAP_MS)
        ),
    },
    status: state,
    routes,
    inventory: latest?.routes ?? [],
    ...recoveryEvidence(scheduled.at(-1), expected),
  };
};

// An absent provider is not an observed provider. Keep it out of incident
// evaluation, but do not announce a healthy pool without its forecast.
export const inventoryKnown = (status: Status, expected?: MonitorInventory) => {
  if (!expected) {
    return true;
  }
  // A provider whose every account an administrator disconnected is known:
  // it has no capacity on purpose.
  const known = new Set(
    status.providers
      .filter(
        (row) =>
          row.state === "healthy" ||
          row.state === "low" ||
          row.withdrawn === "all"
      )
      .map((row) => row.provider)
  );
  return [...expected.keys()].every((provider) => known.has(provider));
};
