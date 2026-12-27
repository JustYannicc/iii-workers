import { hasRoom } from "pool-routing";
import type { Route, Selection, Snapshot } from "pool-routing";
import { limitsFor } from "pool-routing/claude-windows";

import type { Hold } from "./store.ts";
import { RoutingError } from "./types.ts";

type Demand = Pick<Selection, "estimate" | "cost">;

export const accountLimit = (retryAfterSeconds = 1) =>
  new RoutingError({
    reason: "capacity",
    accountLimit: true,
    retryAfterSeconds,
  });

// Only count the limits that the ticket reserved, and only while they are still
// the ones that count for its model. A limit that is empty by now closes the
// account to an ordinary ticket, even another family's week it never booked.
const heldShortfall = (
  route: Route,
  view: Snapshot,
  now: number,
  demand: Demand,
  hold: Hold
) => {
  if (
    !hold.lastResort &&
    limitsFor(route, now).length !== hold.estimates.length
  ) {
    return false;
  }
  let short = !hold.lastResort && route.windows.some((w) => w.remaining === 0);
  for (const estimate of hold.estimates) {
    const window = route.windows.find((w) => w.bucket === estimate.bucket);
    if (
      !window ||
      window.unit !== estimate.unit ||
      window.observedAt < estimate.observedAt
    ) {
      return false;
    }
    short ||= !hasRoom(route, window, view, demand);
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
  demand: Demand,
  hold?: Hold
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
  return hold
    ? heldShortfall(route, view, now, demand, hold)
    : limitsFor(route, now).some((w) => !hasRoom(route, w, view, demand));
};
