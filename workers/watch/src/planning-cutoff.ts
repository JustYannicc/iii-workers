import { resetLead } from "pool-routing/claude-windows";

import { cycleStart, nextBoundary } from "./calendar.ts";
import { countsEachLimit } from "./codex-limits.ts";
import {
  DEFAULT_MAX_SAMPLE_GAP_MS,
  LONGEST_CARRIED_MS,
  consistentScopes,
  observedInTime,
  planBalance,
} from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { routeKey } from "./replay.ts";
import { renewed } from "./subscription-cycle.ts";

// A reset at the opening belongs to the next week. Test the last
// millisecond before it without extending the age limit by a millisecond. Where
// the plan counts each limit, an answer only has to be current in its own
// capture.
export const freshAtClose = (provider: string, end: Reading, cutoff: number) =>
  cutoff - end.at < DEFAULT_MAX_SAMPLE_GAP_MS &&
  end.routes.every(
    (route) =>
      route.provider !== provider ||
      (countsEachLimit(provider, end)
        ? observedInTime(
            route,
            end.at,
            end.at,
            DEFAULT_MAX_SAMPLE_GAP_MS,
            end.at,
            LONGEST_CARRIED_MS
          )
        : observedInTime(
            route,
            end.at,
            cutoff - 1,
            DEFAULT_MAX_SAMPLE_GAP_MS - 1
          ))
  );

// Account-local bucket names can differ on an equivalent subscription.
// Keep which models draw on each balance so replay cannot replace one
// common allowance with a separate allowance for each model.
const bucketModels = (routes: readonly RouteReading[]) => {
  const models = new Map<string, string[]>();
  for (const route of routes) {
    for (const window of route.windows) {
      if (!window.shared) {
        const group = models.get(window.bucket) ?? [];
        group.push(route.model);
        models.set(window.bucket, group);
      }
    }
  }
  return models;
};

// A later purchase fills a historical slot only when the template
// describes its actual models, stream limits and quota windows.
export const planSignature = (routes: readonly RouteReading[]) => {
  const models = routes.length > 1 ? bucketModels(routes) : undefined;
  return JSON.stringify(
    routes
      .map((route) =>
        JSON.stringify([
          route.model,
          route.billing,
          route.maxStreams,
          route.windows
            .map((w) =>
              JSON.stringify([
                w.shared ? w.bucket : models?.get(w.bucket)?.toSorted(),
                w.kind,
                w.unit,
                w.limit,
                w.cadence,
                w.cadence === "fixed" ? w.periodMs : null,
                w.timeZone,
              ])
            )
            .toSorted(),
        ])
      )
      .toSorted()
  );
};

// Only the reset schedule crosses the cutoff. Opening balances can
// change in just one unit and need not form a replayable historical load.
const resetAtOpening = (window: WindowReading, at: number) => {
  const { resetAt, periodMs, cadence, timeZone } = window;
  if (resetAt === null || periodMs === null || periodMs <= 0 || !cadence) {
    return null;
  }
  if (resetAt > at) {
    return resetAt;
  }
  if (cadence === "fixed") {
    const cycles = 1 + Math.floor((at - resetAt) / periodMs);
    return resetAt + cycles * periodMs;
  }
  return nextBoundary(resetAt, cadence, timeZone);
};

// Claude and Codex run no clock while a limit is unused, and the next cycle
// starts with the next use, not where the last one ended.
const followsUse = (
  counted: boolean,
  route: RouteReading,
  last: WindowReading,
  window: WindowReading
) =>
  counted &&
  resetLead(route) > 0 &&
  last.cadence === "fixed" &&
  (window.resetAt === null ||
    cycleStart(window, resetLead(route)) !== undefined) &&
  window.periodMs !== null &&
  (last.resetAt === null ||
    renewed(last.resetAt, { ...window, periodMs: window.periodMs }));

// A new account can supply a historical slot only when the configured
// template was present at the close and carries the same plan today.
export const compatibleInventory = (
  provider: string,
  closing: Reading,
  opening: Reading | undefined,
  inventoryNow: Reading,
  reference: string | undefined
) => {
  const inventory = (row: Reading) =>
    Map.groupBy(
      row.routes.filter((route) => route.provider === provider),
      (route) => route.account
    );
  const prior = inventory(closing);
  const template = reference === undefined ? undefined : prior.get(reference);
  for (const [account, routes] of inventory(inventoryNow)) {
    const expected = prior.get(account) ?? template;
    if (!expected || planSignature(routes) !== planSignature(expected)) {
      return false;
    }
  }
  if (!opening || opening.at - closing.at >= DEFAULT_MAX_SAMPLE_GAP_MS) {
    return true;
  }
  const routes = opening.routes.filter((r) => r.provider === provider);
  if (
    opening.unavailable === true ||
    !routes.length ||
    !consistentScopes(routes)
  ) {
    return false;
  }
  const openingAccounts = inventory(opening);
  const counted = countsEachLimit(provider, opening);
  return routes.every((route) => {
    if (
      !route.connected ||
      route.unavailable === true ||
      !observedInTime(
        route,
        opening.at,
        opening.at,
        DEFAULT_MAX_SAMPLE_GAP_MS,
        ...planBalance(
          counted,
          opening.at,
          opening.at,
          DEFAULT_MAX_SAMPLE_GAP_MS
        )
      )
    ) {
      return false;
    }
    if (!prior.has(route.account)) {
      return (
        template !== undefined &&
        planSignature(openingAccounts.get(route.account) ?? []) ===
          planSignature(template)
      );
    }
    const key = routeKey(route);
    const before = prior.get(route.account)?.find((r) => routeKey(r) === key);
    return (
      before !== undefined &&
      route.windows.every((window) => {
        const last = before.windows.find((w) => w.bucket === window.bucket);
        return (
          last !== undefined &&
          ((window.resetAt !== null &&
            resetAtOpening(last, opening.at) === window.resetAt) ||
            followsUse(counted, route, last, window))
        );
      })
    );
  });
};
