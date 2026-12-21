// A stand-in for watch::status that answers from the synthetic pool (pool.ts) as v1 does. It
// publishes per provider the level, by the source-owned rules (level-rules.ts) at quarter closes,
// the account counts, the next reset (a calendar window's, which depends on the calendar only; a
// window that starts on first use publishes none) and incidents from independent checks, and no
// exact capacity figure: `deficit`, `exhaustionAt`, `exactAt` and `unit` are always null.
// readings.ts says where a gated exact reading would fall, for the audit's controls.
import type {
  IncidentView,
  ProviderView,
  StatusView,
} from "../../src/team/panels-contract.ts";
import {
  accountLevel,
  afterClose,
  providerLevel,
  windowLevel,
} from "./level-rules.ts";
import type { Level, Published, WindowEvidence } from "./level-rules.ts";
import {
  activeIn,
  certified,
  DAY,
  drawsOn,
  END,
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

const evidenceAt = (
  pool: Pool,
  name: string,
  provider: Provider,
  close: number
): WindowEvidence => {
  const window = windowAt(pool, name, close);
  if (window === null) {
    return { kind: "idle" };
  }
  let drawn = 0;
  for (const draw of draws(pool, name)) {
    if (draw.at >= window.start && draw.at < close) {
      drawn += draw.amount;
    }
  }
  return {
    drawn,
    kind: "active",
    remaining: provider.limit - drawn,
    sinceReset: close - window.start,
    toReset: window.end - close,
  };
};

const timelines = new WeakMap<Pool, Map<string, ReadonlyMap<number, Level>>>();

/** The published level at every quarter close of the pool's span, for one provider. */
const timeline = (pool: Pool, name: string) => {
  const known =
    timelines.get(pool) ?? new Map<string, ReadonlyMap<number, Level>>();
  timelines.set(pool, known);
  const cached = known.get(name);
  if (cached !== undefined) {
    return cached;
  }
  const levels = new Map<number, Level>();
  const provider = PROVIDERS.get(name);
  let state: Published | undefined;
  let windowBefore: Level | undefined;
  for (const close of quarters(START + QUARTER, END + QUARTER)) {
    if (provider !== undefined) {
      // One account with one window per provider here.
      const window = windowLevel(
        evidenceAt(pool, name, provider, close),
        windowBefore
      );
      windowBefore = window;
      state = afterClose(state, providerLevel([accountLevel([window])]));
      levels.set(close, state.level);
    }
  }
  known.set(name, levels);
  return levels;
};

/** The level the rules publish for a provider at `now`: as of the last quarter close. */
export const levelAt = (pool: Pool, name: string, now: number): Level =>
  timeline(pool, name).get(floorQuarter(now)) ?? "unknown";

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

// Healthy counts accounts by connection and health-check state only: quota exhaustion, rate-limit
// holds and saturation never change it, so it is fixed per provider here.
const providerAt = (
  pool: Pool,
  name: string,
  provider: Provider,
  now: number
): ProviderView => ({
  deficit: null,
  exactAt: null,
  exhaustionAt: null,
  healthy: provider.healthy,
  level: levelAt(pool, name, now),
  // A first-use window publishes no reset; a calendar window's depends on the calendar only.
  nextResetAt:
    provider.reset.kind === "calendar-day"
      ? (windowAt(pool, name, now)?.end ?? null)
      : null,
  paid: provider.paid,
  provider: name,
  unit: null,
});

// From an independent health check, with no member's requests behind it.
const HEARTBEAT: IncidentView = {
  kind: "heartbeat",
  openedAt: null,
  provider: "codex",
  severity: "warning",
  updatedAt: null,
};

/** What the stand-in answers at `now`: no usage incident, since no exact figure is published. */
export const statusAt = (pool: Pool, now: number): StatusView => ({
  asOf: floorQuarter(now),
  incidents: [HEARTBEAT],
  providers: [...PROVIDERS].map(([name, provider]) =>
    providerAt(pool, name, provider, now)
  ),
});
