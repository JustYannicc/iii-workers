// The synthetic pool (pool.ts) as the Watch worker records it: one regular capture at every
// quarter close (and one at the moment asked, between closes), each route with its window's
// balance, so Watch's own view builder (`pageStatus`) and handler (`statusLive`) answer from it.
// Nothing here decides a level, a reset or a count: Watch does, by its own rules.
import { Effect } from "effect";

// The Watch worker's own view builder and handler, run as they are; its package exports neither,
// so they are read from its source.
import type { PageReading } from "../../../watch/src/page-status.ts";
import { pageStatus } from "../../../watch/src/page-status.ts";
import type {
  Reading,
  RouteReading,
  WindowReading,
} from "../../../watch/src/readings.ts";
import { statusLive } from "../../../watch/src/status.ts";
import {
  activeIn,
  certified,
  DAY,
  drawsOn,
  PROVIDERS,
  QUARTER,
  quarters,
  START,
} from "./pool.ts";
import type { Draw, Pool, Provider } from "./pool.ts";

export interface Window {
  readonly start: number;
  readonly end: number;
}

const floorQuarter = (at: number) => Math.floor(at / QUARTER) * QUARTER;

const drawCache = new WeakMap<Pool, Map<string, readonly Draw[]>>();

const draws = (pool: Pool, name: string) => {
  const known = drawCache.get(pool) ?? new Map<string, readonly Draw[]>();
  drawCache.set(pool, known);
  const found = known.get(name) ?? drawsOn(pool, name);
  known.set(name, found);
  return found;
};

/** A first-use provider's windows in order: each opens at the first draw after the last closed. */
export const firstUseWindows = (pool: Pool, name: string): Window[] => {
  const provider = PROVIDERS.get(name);
  if (provider?.reset.kind !== "first-use") {
    return [];
  }
  const { period } = provider.reset;
  const windows: Window[] = [];
  let end = Number.NEGATIVE_INFINITY;
  for (const draw of draws(pool, name)) {
    if (draw.at >= end) {
      end = draw.at + period;
      windows.push({ end, start: draw.at });
    }
  }
  return windows;
};

/** The window open at `at`, or null when a first-use window has not started or has expired. */
export const windowAt = (pool: Pool, name: string, at: number) => {
  const provider = PROVIDERS.get(name);
  if (provider === undefined) {
    return null;
  }
  if (provider.reset.kind === "calendar-day") {
    const start = Math.floor(at / DAY) * DAY;
    return { end: start + DAY, start };
  }
  return (
    firstUseWindows(pool, name).find(
      (window) => window.start <= at && at < window.end
    ) ?? null
  );
};

const drawnIn = (pool: Pool, name: string, from: number, to: number) => {
  let drawn = 0;
  for (const draw of draws(pool, name)) {
    if (draw.at >= from && draw.at < to) {
      drawn += draw.amount;
    }
  }
  return drawn;
};

/** The provider's window as a capture at `at` would observe it. */
const windowReading = (
  pool: Pool,
  name: string,
  provider: Provider,
  at: number
): WindowReading => {
  const base = {
    bucket: `${name}-limit`,
    kind: "quota",
    limit: provider.limit,
    observedAt: at,
    reserved: 0,
    shared: provider.accounts.length > 1,
    unit: "tokens",
  } as const;
  const window = windowAt(pool, name, at);
  if (provider.reset.kind === "calendar-day" && window !== null) {
    return {
      ...base,
      cadence: "calendar_day",
      periodMs: DAY,
      remaining: Math.max(
        0,
        provider.limit - drawnIn(pool, name, window.start, at)
      ),
      resetAt: window.end,
      timeZone: "UTC",
    };
  }
  const period =
    provider.reset.kind === "first-use" ? provider.reset.period : DAY;
  if (window === null) {
    // Not started, or expired: the last reset that passed, if any.
    const passed = firstUseWindows(pool, name).findLast(
      (each) => each.end <= at
    );
    return {
      ...base,
      cadence: "fixed",
      periodMs: period,
      remaining: provider.limit,
      resetAt: passed?.end ?? null,
    };
  }
  return {
    ...base,
    cadence: "fixed",
    periodMs: period,
    remaining: Math.max(
      0,
      provider.limit - drawnIn(pool, name, window.start, at)
    ),
    resetAt: window.end,
  };
};

const captureAt = (pool: Pool, at: number): Reading => ({
  at,
  regular: true,
  routes: [...PROVIDERS].flatMap(([name, provider]) => {
    const windows = [windowReading(pool, name, provider, at)];
    return provider.accounts.map((account): RouteReading => ({
      account,
      billing: "quota",
      connected: true,
      healthy: true,
      maxStreams: 4,
      model: "model-a",
      observedAt: at,
      provider: name,
      streams: 0,
      windows,
    }));
  }),
});

const captures = new WeakMap<Pool, Map<number, Reading>>();

const captured = (pool: Pool, at: number) => {
  const known = captures.get(pool) ?? new Map<number, Reading>();
  captures.set(pool, known);
  const found = known.get(at) ?? captureAt(pool, at);
  known.set(at, found);
  return found;
};

// From an independent health check, with no member's requests behind it.
const HEARTBEAT = {
  kind: "heartbeat",
  openedAt: START,
  provider: "codex",
  severity: "warning",
  updatedAt: START,
} as const;

/** What Watch reads for a page at `now`: every quarter close's capture since the pool began. */
export const pageReadingAt = (pool: Pool, now: number): PageReading => {
  const closes = quarters(START + QUARTER, floorQuarter(now) + QUARTER).map(
    (close) => captured(pool, close)
  );
  return {
    history:
      now === floorQuarter(now) ? closes : [...closes, captured(pool, now)],
    incidents: [HEARTBEAT],
    now,
  };
};

/** What Watch's view builder answers at `now`. */
export const statusAt = (pool: Pool, now: number) =>
  pageStatus(pageReadingAt(pool, now));

/** The level Watch's rules publish for a provider at `now`. */
export const levelAt = (pool: Pool, name: string, now: number) =>
  statusAt(pool, now).providers.find((provider) => provider.provider === name)
    ?.level ?? "unknown";

/** Watch's own handler, reading the pool at the clock it is handed. */
export const watchHandler = (pool: Pool, clock: { readonly now: number }) =>
  statusLive(Effect.sync(() => pageReadingAt(pool, clock.now)));

/** The quarters since the provider's window opened, up to `now`'s quarter. */
const quartersSinceReset = (pool: Pool, name: string, now: number) => {
  const window = windowAt(pool, name, floorQuarter(now));
  return window === null
    ? []
    : quarters(floorQuarter(window.start), floorQuarter(now));
};

/** Whether every quarter since the provider's window opened had three or more members. */
export const chainHolds = (pool: Pool, name: string, now: number) =>
  quartersSinceReset(pool, name, now).every((quarter) =>
    certified(pool, name, quarter)
  );

/** The fewest members active in a quarter since the provider's window opened. */
export const fewestActive = (pool: Pool, name: string, now: number) =>
  Math.min(
    ...quartersSinceReset(pool, name, now).map(
      (quarter) => activeIn(pool, name, quarter).length
    )
  );
