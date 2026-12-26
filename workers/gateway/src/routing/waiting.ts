// How long a refused caller waits: until the first account is usable again.
import { spendable } from "pool-routing";
import type { Route, Snapshot, Window } from "pool-routing";

import { bindingWindows } from "./claude-fallback.ts";
import type { Request } from "./types.ts";

type Estimate = Request["estimate"];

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

const units = (estimate: Estimate, { unit }: Window) =>
  Math.max(1, estimate[unit] ?? 0);

// Only a reset helps a limit the provider itself reports as used up. What the
// pool's own bookings fill comes free with the next reading, and so does a
// limit without a reset time as soon as the provider names one.
const limitWait = (window: Window, estimate: Estimate, now: number) =>
  window.resetAt !== null &&
  window.resetAt > now &&
  window.remaining < units(estimate, window)
    ? window.resetAt - now
    : Math.max(soon, window.observedAt + readingMs - now);

const accountWait = (
  route: Route,
  view: Snapshot,
  estimate: Estimate,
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
    .filter((w) => spendable(route.provider, w, view) < units(estimate, w))
    .map((w) => limitWait(w, estimate, now));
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
  estimate: Estimate,
  now: number
) => {
  const waits = routes.map((r) => accountWait(r, view, estimate, now));
  const known = waits.filter((wait) => wait.known);
  return {
    seconds: seconds(waits),
    back: known.length > 0 ? seconds(known) : undefined,
  };
};
