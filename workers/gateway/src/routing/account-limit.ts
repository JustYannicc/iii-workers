import { spendable } from "pool-routing";
import type { Route, Snapshot } from "pool-routing";

import type { Hold } from "./store.ts";
import { RoutingError } from "./types.ts";
import type { Request } from "./types.ts";

export const accountLimit = (retryAfterSeconds = 1) =>
  new RoutingError({
    reason: "capacity",
    accountLimit: true,
    retryAfterSeconds,
  });

// Only count the counters that the ticket reserved. A last-resort hold
// can intentionally omit a family counter that does not apply to the model.
const heldShortfall = (route: Route, view: Snapshot, hold: Hold) => {
  if (!hold.lastResort && route.windows.length !== hold.estimates.length) {
    return false;
  }
  let short = false;
  for (const estimate of hold.estimates) {
    const window = route.windows.find((w) => w.bucket === estimate.bucket);
    if (
      !window ||
      window.unit !== estimate.unit ||
      window.observedAt < estimate.observedAt
    ) {
      return false;
    }
    short ||= spendable(route.provider, window, view) < estimate.amount;
  }
  return short;
};

// A routing 429 can also mean a local limit or a change in policy.
// Only run after failed selection and the inventory check. At dispatch
// the snapshot must exclude the ticket's own debit and stream.
export const constrained = (
  route: Route,
  view: Snapshot,
  now: number,
  demand: Pick<Request, "estimate"> | Hold
) => {
  if (route.billing !== "quota" || !route.account || route.maxStreams <= 0) {
    return false;
  }
  const stream = view.streams.find(
    (s) => s.provider === route.provider && s.account === route.account
  );
  if (stream && (stream.retryAt > now || stream.count >= route.maxStreams)) {
    return true;
  }
  return "estimate" in demand
    ? route.windows.some(
        (w) =>
          spendable(route.provider, w, view) < (demand.estimate[w.unit] ?? 0)
      )
    : heldShortfall(route, view, demand);
};
