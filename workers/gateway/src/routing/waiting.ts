// How long a refused caller waits: until the first account is usable again.
import { hasRoom, needed } from "pool-routing";
import type { Route, Selection, Snapshot, Window } from "pool-routing";

import { bindingWindows } from "./claude-fallback.ts";

type Demand = Pick<Selection, "estimate" | "cost">;

const soon = 1000;

/** `known` says that the account is back by then. Otherwise it is only worth
 * another look, for example at an account without a free place. */
interface Wait {
  readonly ms: number;
  readonly known: boolean;
}

/** How long the proxy hands out one reading of a subscription. The first
 * request after that reads the provider again: `reuseMs` in examples/cliproxy. */
const readingMs = 45_000;

const atLeast = (route: Route, window: Window, demand: Demand) =>
  Math.max(1, needed(route, window, demand));

// Only a reset helps a limit the provider itself reports as used up. What the
// pool's own bookings fill comes free with the next reading, and so does a
// limit without a reset time as soon as the provider names one.
const limitWait = (window: Window, units: number, now: number) =>
  window.resetAt !== null && window.resetAt > now && window.remaining < units
    ? window.resetAt - now
    : Math.max(soon, window.observedAt + readingMs - now);

const accountWait = (
  route: Route,
  view: Snapshot,
  demand: Demand,
  now: number
): Wait => {
  const stream = view.streams.find(
    (s) => s.provider === route.provider && s.account === route.account
  );
  const resting = (stream?.retryAt ?? 0) - now;
  const rest = Math.max(soon, resting);
  const full = stream !== undefined && stream.count >= route.maxStreams;
  if (!route.healthy || !route.connected || !route.windows.length) {
    return { ms: rest, known: false };
  }
  if (route.billing === "metered") {
    // No reading refills a local ceiling, so its periods stay the hint.
    const ends = route.windows.map((w) => (w.resetAt ?? now + soon) - now);
    return {
      ms: resting > 0 || full ? rest : Math.min(...ends),
      known: false,
    };
  }
  const waits = bindingWindows(route, now)
    .filter((w) => w.remaining <= 0 || !hasRoom(route, w, view, demand))
    .map((w) => limitWait(w, atLeast(route, w, demand), now));
  return {
    ms: Math.max(rest, ...waits),
    known: !full && (resting > 0 || waits.length > 0),
  };
};

const seconds = (waits: readonly Wait[]) => {
  const least = Math.ceil(Math.min(...waits.map(({ ms }) => ms)) / 1000);
  return Number.isSafeInteger(least) && least > 0 ? least : 1;
};

/** Whole seconds, at least one. An account waits for the last of its limits
 * that is used up, the pool for the first account. `back` is there only if an
 * account is known to be back by then. */
export const waitSeconds = (
  routes: readonly Route[],
  view: Snapshot,
  demand: Demand,
  now: number
) => {
  const waits = routes.map((r) => accountWait(r, view, demand, now));
  const known = waits.filter((wait) => wait.known);
  return {
    seconds: seconds(waits),
    back: known.length > 0 ? seconds(known) : undefined,
  };
};
