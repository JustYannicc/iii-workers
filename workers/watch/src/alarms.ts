import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

import { Effect } from "effect";
import { largeRequests, quotaReasons } from "health-contract/forecast-view";

import { WatchUnavailable } from "./failure.ts";
import type { Signal } from "./incidents.ts";
import { exceedsBudget, refusedWork } from "./projection.ts";
import type { Projection, Status } from "./report.ts";
import type { InactiveSampling } from "./sampling-mode.ts";

export interface HealthSample {
  readonly checkedAt: number;
  readonly healthy: boolean;
  readonly mode?: InactiveSampling;
  readonly planningWarning?: string | undefined;
}

interface Flags extends HealthSample {
  readonly deliveryFailed: boolean;
}

// Each task has a private directory. A reader sees an entire previous or new
// heartbeat, and is responsible for alarming independently on an old one.
export const heartbeat = (file: string, flags: Flags) =>
  Effect.tryPromise({
    try: async () => {
      const pending = `${file}.${randomUUID()}`;
      try {
        await writeFile(
          pending,
          JSON.stringify({
            checkedAt: flags.checkedAt,
            healthy: flags.healthy,
            deliveryFailed: flags.deliveryFailed,
            ...(flags.planningWarning !== undefined &&
              !flags.mode && { planningWarning: flags.planningWarning }),
            ...(flags.mode && { sampling: "not_configured", mode: flags.mode }),
          }),
          { flag: "wx", mode: 0o600 }
        );
        await rename(pending, file);
      } finally {
        await rm(pending, { force: true });
      }
    },
    catch: () =>
      new WatchUnavailable({ message: "Cannot publish worker health" }),
  });

interface Signals {
  readonly status: Status;
  readonly projection: Projection;
  readonly overBudget?: boolean | undefined;
  readonly breaches: ReadonlySet<string>;
  /** Providers whose dial is below the reserve. */
  readonly belowReserve?: readonly string[] | undefined;
  readonly failures: ReadonlyMap<string, boolean> | null;
  readonly annualLimit: number | null;
  readonly missing: boolean;
  readonly unverifiedReadings?: ReadonlySet<string>;
}

const when = (at: number | null) =>
  at === null || Math.abs(at) > 8_640_000_000_000_000
    ? "unknown"
    : new Date(at).toISOString();
const count = (n: number | null | undefined) =>
  n === null || n === undefined ? "unknown" : String(n);

const poolAlerts = (
  current: Projection["stages"][number] | undefined,
  limit: number | null,
  missing: boolean,
  overBudget?: boolean
): Signal[] => {
  const signals: Signal[] = [];
  if (missing) {
    signals.push({
      provider: "pool",
      kind: "heartbeat",
      severity: "critical",
      details: "No recent provider inventory.",
    });
  }
  if (
    current &&
    current.annualUsd !== null &&
    limit !== null &&
    (overBudget ?? exceedsBudget(current, limit))
  ) {
    const spend = current.annualUsd.toFixed(2);
    const budget = limit.toFixed(2);
    signals.push({
      provider: "pool",
      kind: "budget",
      severity: "warning",
      details:
        spend === budget
          ? "Annualized run rate exceeds the budget before rounding."
          : `Annualized run rate of USD ${spend} exceeds the budget of USD ${budget}.`,
    });
  }
  return signals;
};

// A dial that is below the reserve for a moment says little. So many minutes in a
// row do.
const dialMinutes = 15;

const shortage = {
  grown:
    "The accounts with a weekly limit miss the configured reserve at the use of past weeks. The team has grown since.",
  past: "Demand exceeded the configured reserve in each of the last two weeks.",
  period:
    "Demand within one limit period exceeds that limit at the configured reserve.",
  refused:
    "Measured weekly demand alone exceeds capacity at the configured reserve.",
  week: "Weekly demand exceeds capacity at the configured reserve.",
  // The calculation gave nothing, and the forecast says why.
  weekAlone:
    "Accounts are probably running short. The weekly limits alone need more accounts than there are at the configured reserve.",
  // The page can name fewer accounts than there are while this warns.
  largeRequests:
    "Accounts are probably running short. Large requests within five hours can need more accounts than the week alone, and the least the forecast names counts only the week.",
} as const;

export const pausedRecoveries = ({
  status,
  projection,
  failures,
  unverifiedReadings,
  annualLimit,
}: Signals) => {
  const paused = new Map<string, ReadonlySet<string>>();
  const [current] = projection.stages;
  if (
    annualLimit === null ||
    current === undefined ||
    current.annualUsd === null
  ) {
    paused.set("pool", new Set(["budget"]));
  }
  for (const row of status.providers) {
    const kinds = new Set<string>();
    if (unverifiedReadings?.has(row.provider) === true) {
      kinds.add("readings");
      kinds.add("capacity");
    }
    if (failures === null || !failures.has(row.provider)) {
      kinds.add("failures");
    }
    if (row.state === "learning" || row.state === "disconnected") {
      kinds.add("capacity");
    }
    if (
      current?.providers.some(
        (p) =>
          p.provider === row.provider &&
          (p.quality === "ready" || p.reason === largeRequests)
      ) !== true
    ) {
      kinds.add("reserve");
    }
    paused.set(row.provider, kinds);
  }
  return paused;
};

// A reading can expire between captures. Keep its unknown marker so
// checking the clock cannot clear an unrelated incident for that provider.
export const timeAlerts = (signals: readonly Signal[]) =>
  signals.filter(
    (signal) =>
      signal.kind === "heartbeat" ||
      signal.kind === "readings" ||
      signal.state === "unknown"
  );

const reserveDetails = ({
  additional,
  bindingAt,
  monthlyUsd,
  quality,
  reason,
  shortLimit,
}: Projection["stages"][number]["providers"][number]) => {
  if (reason === refusedWork) {
    return shortage[shortLimit ?? "refused"];
  }
  if (reason === largeRequests) {
    return shortage.largeRequests;
  }
  if (reason === quotaReasons.grown) {
    return shortage.grown;
  }
  if (quality !== "ready") {
    return shortLimit === "week" ? shortage.weekAlone : undefined;
  }
  return `Repeated or projected reserve breach. Limiting interval ${when(bindingAt)}. Additional accounts ${count(additional)}. Incremental monthly USD ${count(monthlyUsd)}.`;
};

export const alerts = ({
  belowReserve,
  status,
  projection,
  breaches,
  overBudget,
  failures,
  annualLimit,
  missing,
}: Signals): readonly Signal[] => {
  const signals: Signal[] = [];
  // Only the current enrollment may page. Later stages are what-if scenarios.
  const [current] = projection.stages;
  signals.push(...poolAlerts(current, annualLimit, missing, overBudget));
  for (const p of status.providers) {
    const { provider } = p;
    const plan = current?.providers.find((row) => row.provider === provider);
    const common = { provider, severity: "warning" } as const;
    if (p.state === "stale") {
      signals.push(
        {
          ...common,
          kind: "unknown",
          state: "unknown",
          details: "Incomplete evidence.",
        },
        {
          ...common,
          kind: "readings",
          severity: "critical",
          details: "Quota readings are stale. Check the provider connection.",
        }
      );
    }
    if (p.state === "low" || p.state === "exhausted") {
      signals.push({
        ...common,
        kind: "capacity",
        severity: p.state === "exhausted" ? "critical" : "warning",
        details: "Capacity needs attention.",
      });
    }
    if (failures?.get(provider) === true) {
      signals.push({
        ...common,
        kind: "failures",
        details:
          "The provider failure rate exceeded its threshold during a complete 15-minute interval.",
      });
    }
    const details =
      plan && breaches.has(provider) ? reserveDetails(plan) : undefined;
    if (details !== undefined) {
      signals.push({ ...common, kind: "reserve", details });
    } else if (belowReserve?.includes(provider) === true) {
      signals.push({
        ...common,
        details: shortage.largeRequests,
        kind: "reserve",
        observations: dialMinutes,
      });
    }
  }
  return signals;
};
