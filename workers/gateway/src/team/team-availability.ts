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
  let until = now + Math.min(120_000, maxAgeMs);
  let reason: TeamAvailability["reason"] = "no_route";
  let restricted = false;
  const eligible = routes.filter(
    (r) =>
      r.billing === "quota" &&
      r.inactive !== true &&
      !state.exclusions.some((m) => sameModel(m, r)) &&
      addressable(r, routes)
  );
  for (const r of eligible) {
    if (!compatibleBudget(state, routes, r.provider, now)) {
      return;
    }
    if (blocked.has(r.account)) {
      if (reason === "no_route") {
        reason = "blocked";
      }
      continue;
    }
    if (!r.connected || !r.healthy || !r.windows.length) {
      reason = "no_reading";
      continue;
    }
    const deadline = Math.min(until, readingDeadline(r, maxAgeMs, now));
    if (deadline <= now || !currentReadings(r, state)) {
      return;
    }
    const choice = chooseRoute({
      routes: [r],
      now,
      maxAgeMs,
      estimate,
      snapshot: view,
    });
    if (choice) {
      if (r.restriction !== null) {
        restricted = true;
        continue;
      }
      return { reason: "candidate", until: deadline };
    }
    until = deadline;
    const stream = view.streams.find(
      (s) => s.account === r.account && s.provider === r.provider
    );
    if (stream && stream.retryAt > now) {
      until = Math.min(until, stream.retryAt);
    }
    if (reason !== "no_reading") {
      reason =
        stream && (stream.retryAt > now || stream.count >= r.maxStreams)
          ? "blocked"
          : "limits";
    }
  }
  return { reason: restricted ? "restricted" : reason, until };
};
