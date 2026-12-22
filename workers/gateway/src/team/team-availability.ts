import type { Route } from "pool-routing";

import { compatibleBudget } from "../routing/budgets.ts";
import { resolve, sameModel } from "../routing/policy.ts";
import {
  chooseRoute,
  currentReadings,
  snapshot,
} from "../routing/reservations.ts";
import { inventoryValid } from "../routing/router.ts";
import { prune } from "../routing/store.ts";
import type { State } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import type { TeamAvailability } from "./writer-signals.ts";

const readingDeadline = (r: Route, maxAgeMs: number, now: number) => {
  if (r.observedAt > now || r.windows.some((w) => w.observedAt > now)) {
    return 0;
  }
  // The sidecar also refuses a quota observation older than one minute.
  let deadline = r.observedAt + Math.min(maxAgeMs, 60_000);
  for (const w of r.windows) {
    deadline = Math.min(deadline, w.observedAt + maxAgeMs, w.resetAt);
  }
  return deadline;
};

const addressable = (r: Route, routes: readonly Route[]) =>
  resolve(routes, r.model, r.provider, "quota") !== undefined &&
  [r.model, ...r.aliases].some(
    (name) => resolve(routes, name, undefined, "quota") !== undefined
  );

type Settings = Pick<TeamConfig, "reserve" | "inactiveAccounts" | "maxAgeMs">;

const observeAt = (
  config: Settings,
  routes: readonly Route[],
  stored: State,
  blocked: ReadonlySet<string>,
  now: number,
  inventoryMs: number
) => {
  const { maxAgeMs, reserve } = config;
  if (
    !inventoryValid(routes, now, maxAgeMs, new Set(config.inactiveAccounts))
  ) {
    return;
  }
  const state = prune(stored, now, maxAgeMs);
  const view = snapshot(state);
  const estimate = {
    requests: 1,
    tokens: reserve.tokens,
    micros: reserve.micros,
    basis_points: reserve.basisPoints,
  };
  const sampleDeadline = now + Math.min(120_000, maxAgeMs);
  const eligible = routes.filter(
    (r) =>
      r.billing === "quota" &&
      r.inactive !== true &&
      !state.exclusions.some((m) => sameModel(m, r)) &&
      addressable(r, routes)
  );
  return eligible.map((r): TeamAvailability | undefined => {
    if (!compatibleBudget(state, routes, r.provider, now)) {
      return undefined;
    }
    if (blocked.has(r.account)) {
      return { reason: "blocked", until: sampleDeadline };
    }
    if (!r.connected || !r.healthy || !r.windows.length) {
      // Both a 12 s usage timeout and the 20 s inventory cutoff can leave
      // blanks. Only a faster inventory rules out both sidecar deadlines.
      if (!(inventoryMs >= 0 && inventoryMs < 12_000) || r.windows.length) {
        return undefined;
      }
      const until =
        r.observedAt === 0
          ? sampleDeadline
          : Math.min(sampleDeadline, readingDeadline(r, maxAgeMs, now));
      return until > now ? { reason: "no_reading", until } : undefined;
    }
    const until = Math.min(sampleDeadline, readingDeadline(r, maxAgeMs, now));
    if (until <= now || !currentReadings(r, state)) {
      return undefined;
    }
    const choice = chooseRoute({
      routes: [r],
      now,
      maxAgeMs,
      estimate,
      snapshot: view,
    });
    if (choice) {
      return {
        reason: r.restriction === null ? "candidate" : "restricted",
        until,
      };
    }
    const stream = view.streams.find(
      (s) => s.account === r.account && s.provider === r.provider
    );
    if (stream && stream.retryAt > now) {
      return { reason: "blocked", until: Math.min(until, stream.retryAt) };
    }
    return {
      reason: stream && stream.count >= r.maxStreams ? "blocked" : "limits",
      until,
    };
  });
};

// Admission prunes at database time. A route must give the same answer
// there and on the writer clock, including across a cooldown or reset.
export const teamAvailability = (
  config: Settings,
  routes: readonly Route[],
  stored: State,
  blocked: ReadonlySet<string>,
  now: number,
  databaseTime = now,
  inventoryMs = Number.POSITIVE_INFINITY
): TeamAvailability | undefined => {
  const observe = (time: number) =>
    observeAt(config, routes, stored, blocked, time, inventoryMs);
  const local = observe(now);
  const database = databaseTime === now ? local : observe(databaseTime);
  if (!local || !database) {
    return;
  }
  // Pruning leaves model exclusions and inventory order unchanged.
  const observations = local.map(
    (item, index): TeamAvailability | undefined => {
      const other = database[index];
      if (!item || !other || item.reason !== other.reason) {
        return undefined;
      }
      return {
        reason: item.reason,
        until: Math.min(item.until, now + (other.until - databaseTime)),
      };
    }
  );
  return summarize(observations, now + Math.min(120_000, config.maxAgeMs));
};

// One current candidate proves availability until its own deadline.
// A negative verdict needs every eligible account and expires with the first.
const summarize = (
  observations: readonly (TeamAvailability | undefined)[],
  sampleDeadline: number
): TeamAvailability | undefined => {
  let candidateUntil = 0;
  let until = sampleDeadline;
  const reasons = new Set<TeamAvailability["reason"]>();
  let unknown = false;
  for (const item of observations) {
    if (!item) {
      unknown = true;
    } else if (item.reason === "candidate") {
      candidateUntil = Math.max(candidateUntil, item.until);
    } else {
      reasons.add(item.reason);
      until = Math.min(until, item.until);
    }
  }
  if (candidateUntil > 0) {
    return { reason: "candidate", until: candidateUntil };
  }
  if (unknown) {
    return;
  }
  for (const reason of [
    "restricted",
    "no_reading",
    "blocked",
    "limits",
  ] as const) {
    if (reasons.has(reason)) {
      return { reason, until };
    }
  }
  return { reason: "no_route", until };
};
