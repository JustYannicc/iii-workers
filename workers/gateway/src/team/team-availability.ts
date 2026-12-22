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

// A candidate for the minimum reservation, without a caller, grant or pin.
// The writer still authorizes the actual spelling and checks input size.
export const teamAvailability = (
  config: Pick<TeamConfig, "reserve" | "inactiveAccounts" | "maxAgeMs">,
  routes: readonly Route[],
  stored: State,
  blocked: ReadonlySet<string>,
  now: number
): TeamAvailability | undefined => {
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
  const observations = eligible.map((r): TeamAvailability | undefined => {
    if (!compatibleBudget(state, routes, r.provider, now)) {
      return undefined;
    }
    if (blocked.has(r.account)) {
      return { reason: "blocked", until: sampleDeadline };
    }
    if (!r.connected || !r.healthy || !r.windows.length) {
      return { reason: "no_reading", until: sampleDeadline };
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
  return summarize(observations, sampleDeadline);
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
