import { recapture } from "./capture-format.ts";
import type { LayoutCache } from "./capture-layout.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { unreadAccounts } from "./unread-accounts.ts";

const provider = "claude";

// Once the date has passed, the limit is whole and no clock runs until the
// next use.
const carried = (w: WindowReading, at: number): WindowReading =>
  w.resetAt !== null && w.resetAt <= at
    ? {
        ...w,
        observedAt: w.resetAt,
        remaining: w.limit ?? w.remaining,
        reserved: 0,
        resetAt: null,
      }
    : w;

const current = (observedAt: number, at: number) =>
  observedAt <= at && at - observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

const bridgeRoute = (
  route: RouteReading,
  before: readonly RouteReading[],
  at: number
): RouteReading | undefined => {
  const prior = before.find(
    (r) =>
      r.provider === provider &&
      r.account === route.account &&
      r.model === route.model
  );
  if (
    prior === undefined ||
    prior.windows.length === 0 ||
    route.unavailableReason !== undefined ||
    prior.windows.some((w) => !current(w.observedAt, at))
  ) {
    return;
  }
  return {
    ...prior,
    // The account itself was still seen, only its balance was not.
    observedAt: current(route.observedAt, at)
      ? Math.max(route.observedAt, prior.observedAt)
      : prior.observedAt,
    streams: route.streams,
    windows: prior.windows.map((w) => carried(w, at)),
  };
};

/** A stored minute lacks a Claude account whose session ended between the
 * provider's answer and the capture. Its last answer stays current for two
 * minutes, as every reading does. Fill in the account for planning until
 * then. What is stored does not change. */
export const bridgeReadings = (
  history: readonly Reading[]
): readonly Reading[] => {
  const cache: LayoutCache = new Map();
  let previous: Reading | undefined;
  return history.map((row) => {
    const before = previous;
    previous = row;
    const unread = unreadAccounts(row, provider);
    if (!before || row.unavailable === true || unread.size === 0) {
      return row;
    }
    // An account that was missing before has nothing to carry.
    const missing = unreadAccounts(before, provider);
    if ([...unread].every((account) => missing.has(account))) {
      return row;
    }
    const prior = before.routes;
    const bridged = row.routes.map((route) =>
      route.provider === provider && unread.has(route.account)
        ? bridgeRoute(route, prior, row.at)
        : undefined
    );
    // Every model of the account, or none.
    const incomplete = new Set(
      row.routes.flatMap((r, i) => (bridged[i] ? [] : [r.account]))
    );
    const routes = row.routes.map((route, i) => {
      const filled = bridged[i];
      return filled && !incomplete.has(route.account) ? filled : route;
    });
    previous = recapture(row, routes, cache);
    return previous;
  });
};
