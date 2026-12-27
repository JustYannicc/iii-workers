import { positiveClaudeWindows } from "pool-routing/claude-windows";

import { DEFAULT_MAX_SAMPLE_GAP_MS, observedInTime } from "./readings.ts";
import type { RouteReading, WindowReading } from "./readings.ts";

// All models on a subscription must describe the same counters. Ignore
// reservations, occupancy, retry holds and the router's health decision.
export const sameCounter = (a: WindowReading, b: WindowReading) =>
  a.bucket === b.bucket &&
  a.claudeWindow === b.claudeWindow &&
  a.limit === b.limit &&
  a.remaining === b.remaining &&
  a.resetAt === b.resetAt &&
  a.observedAt === b.observedAt &&
  a.periodMs === b.periodMs &&
  a.shared === b.shared &&
  a.unit === b.unit &&
  a.kind === b.kind &&
  a.cadence === b.cadence &&
  a.timeZone === b.timeZone;

export const consistentAccount = (
  routes: readonly RouteReading[],
  at: number,
  through: number
) => {
  const [first] = routes;
  if (!first) {
    return;
  }
  const counters = new Map(first.windows.map((w) => [w.bucket, w]));
  if (
    counters.size !== first.windows.length ||
    routes.some(
      (r) =>
        r.provider !== first.provider ||
        r.account !== first.account ||
        r.billing !== first.billing ||
        r.observedAt !== first.observedAt ||
        !r.connected ||
        r.unavailable === true ||
        !observedInTime(r, at, through, DEFAULT_MAX_SAMPLE_GAP_MS) ||
        r.windows.length !== counters.size ||
        new Set(r.windows.map((w) => w.bucket)).size !== counters.size ||
        r.windows.some((w) => {
          const prior = counters.get(w.bucket);
          return !prior || !sameCounter(prior, w);
        })
    ) ||
    first.windows.some(
      (w) =>
        w.limit === null ||
        !Number.isSafeInteger(w.remaining) ||
        w.remaining < 0 ||
        w.remaining > w.limit
    )
  ) {
    return;
  }
  return first;
};

const familyWeeks = new Set<string>([
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_fable",
]);

// Older histories carry no counter names. Keep their existing projection,
// but require an all-model week once the capture identifies its counters.
export const hasClaudeWeek = (route: RouteReading) => {
  if (route.provider !== "claude") {
    return true;
  }
  const names = route.windows.map((w) => w.claudeWindow);
  if (names.every((name) => name === undefined)) {
    return true;
  }
  return (
    names.every((name) => name !== undefined) &&
    new Set(names).size === names.length &&
    names.includes("seven_day")
  );
};

/** A subscription without a weekly limit for all models. The Gateway lets such
 * a reading through only with the proxy's proof, so its limits identify it. */
export const lacksClaudeWeek = (
  route: Pick<RouteReading, "billing" | "connected" | "provider"> & {
    readonly windows: readonly Pick<WindowReading, "claudeWindow">[];
  }
) => {
  const names = new Set(route.windows.map((w) => w.claudeWindow));
  return (
    route.provider === "claude" &&
    route.billing === "quota" &&
    route.connected &&
    !names.has(undefined) &&
    names.size === route.windows.length &&
    names.has("five_hour") &&
    !names.has("seven_day") &&
    [...names].some((name) => name !== undefined && familyWeeks.has(name))
  );
};

// Stored balances include settled charges. This can suggest a last resort
// before the provider reports the zero needed for actual admission.
export const claudeAlternatives = (
  routes: readonly RouteReading[],
  at: number,
  through: number
) => {
  if (!consistentAccount(routes, at, through)) {
    return [];
  }
  return routes.filter((r) => {
    // Gateway already verified the captured set against the pinned inventory.
    const noSession = r.windows.some((w) => w.claudeWindow === "five_hour")
      ? undefined
      : true;
    return positiveClaudeWindows(
      { ...r, noSession, noWeek: lacksClaudeWeek(r) || undefined },
      through,
      (w) => w.claudeWindow
    );
  });
};
