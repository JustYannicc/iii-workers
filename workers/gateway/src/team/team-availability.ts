import type { Route } from "pool-routing";

import { compatibleBudget } from "../routing/budgets.ts";
import { copiedCosts } from "../routing/costs.ts";
import type { KnownCost } from "../routing/costs.ts";
import { matchesInactive, resolve, sameModel } from "../routing/policy.ts";
import {
  chooseRoute,
  currentReadings,
  snapshot,
} from "../routing/reservations.ts";
import { inventoryValid } from "../routing/router.ts";
import { prune } from "../routing/store.ts";
import type { State } from "../routing/store.ts";
import { anyProvider } from "../routing/types.ts";
import type { TeamConfig } from "./config.ts";
import type { TeamAvailability } from "./writer-signals.ts";

const readingDeadline = (r: Route, maxAgeMs: number, now: number) => {
  if (r.observedAt > now || r.windows.some((w) => w.observedAt > now)) {
    return 0;
  }
  // The sidecar also refuses a quota observation older than one minute.
  let deadline = r.observedAt + Math.min(maxAgeMs, 60_000);
  for (const w of r.windows) {
    deadline = Math.min(
      deadline,
      w.observedAt + maxAgeMs,
      w.resetAt ?? deadline
    );
  }
  return deadline;
};

const addressable = (r: Route, routes: readonly Route[]) =>
  resolve(routes, r.model, r.provider, "quota") !== undefined &&
  [r.model, ...r.aliases].some(
    (name) => resolve(routes, name, undefined, "quota") !== undefined
  );

type Settings = Pick<
  TeamConfig,
  "reserve" | "inactiveAccounts" | "maxAgeMs"
> & {
  readonly hasPauseCounter?: boolean;
  readonly costs?: readonly KnownCost[];
};

// A connected blank can come from an already-running usage read.
// Even a disconnected blank can reflect the 5 s vault read deadline,
// earlier than the dial, TLS, usage and whole-inventory deadlines.
const coldSlot = (r: Route, inventoryMs: number) =>
  !r.connected &&
  !r.healthy &&
  !r.windows.length &&
  r.observedAt === 0 &&
  inventoryMs >= 0 &&
  inventoryMs < 5000;

const observeAt = (
  config: Settings,
  routes: readonly Route[],
  stored: State,
  blocked: ReadonlySet<string>,
  now: number,
  inventoryMs: number
) => {
  const { maxAgeMs, reserve } = config;
  const inactive = new Set(config.inactiveAccounts);
  if (
    routes.some((r) => r.provider === anyProvider) ||
    !matchesInactive(routes, inactive)
  ) {
    return;
  }
  const state = prune(stored, now, maxAgeMs);
  // Resolve names across the full inventory, but validate budgets and
  // windows only within the selected provider, as admission does.
  const valid = new Set<string>();
  for (const [provider, group] of Map.groupBy(routes, (r) => r.provider)) {
    if (
      group.some((r) => r.billing === "quota") &&
      inventoryValid(group, now, maxAgeMs, inactive, provider) &&
      compatibleBudget(state, routes, provider, now)
    ) {
      valid.add(provider);
    }
  }
  const view = snapshot(state);
  const cost = config.costs && copiedCosts(config.costs, reserve.basisPoints);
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
    if (!valid.has(r.provider)) {
      return undefined;
    }
    if (!r.connected || !r.healthy || !r.windows.length) {
      return coldSlot(r, inventoryMs)
        ? {
            reason: blocked.has(r.account) ? "blocked" : "no_reading",
            until: sampleDeadline,
          }
        : undefined;
    }
    const until = Math.min(sampleDeadline, readingDeadline(r, maxAgeMs, now));
    if (until <= now || !currentReadings(r, state)) {
      return undefined;
    }
    if (blocked.has(r.account)) {
      return { reason: "blocked", until };
    }
    const choice = chooseRoute({
      routes: [r],
      now,
      maxAgeMs,
      estimate,
      cost,
      snapshot: view,
    });
    if (choice) {
      // Dispatch requires a continuous confirmation through fallback preflight.
      if (choice.fallback && config.hasPauseCounter !== true) {
        return { reason: "blocked", until };
      }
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
  {
    databaseTime = now,
    databaseAgeMs = 0,
    inventoryMs = Number.POSITIVE_INFINITY,
  } = {}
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
      // The database timestamp was taken during the route query. Charge
      // the entire round trip and subsequent work against its lifetime.
      const until = Math.min(
        item.until,
        now - databaseAgeMs + (other.until - databaseTime)
      );
      return until > now ? { reason: item.reason, until } : undefined;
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
