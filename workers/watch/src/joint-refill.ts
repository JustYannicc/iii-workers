import type { MeteredInventory } from "./metered-coverage.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { forecast, sharedProjection } from "./runway.ts";

const minute = 60_000;
const natural = (x: number) => Number.isSafeInteger(x) && x >= 0;

const supported = (w: WindowReading, at: number) =>
  w.shared &&
  w.bucket.length > 0 &&
  w.unit.length > 0 &&
  (w.kind === "rate" || (w.kind === "spend" && w.unit === "micros")) &&
  w.observedAt === at &&
  natural(w.remaining) &&
  natural(w.reserved) &&
  w.reserved <= w.remaining &&
  w.limit !== null &&
  natural(w.limit) &&
  w.periodMs !== null &&
  natural(w.periodMs) &&
  w.resetAt !== null &&
  natural(w.resetAt) &&
  ((w.cadence === "fixed" && w.resetAt - at <= w.periodMs) ||
    w.cadence === "calendar_day" ||
    w.cadence === "calendar_month");

const usable = (r: RouteReading, at: number) =>
  r.billing === "metered" &&
  r.connected &&
  r.healthy &&
  r.unavailable !== true &&
  r.observedAt === at &&
  natural(r.streams) &&
  natural(r.maxStreams) &&
  r.streams < r.maxStreams &&
  r.windows.every((w) => supported(w, at));

// Scope only. Even identical observations cannot reveal an omitted meter.
const project = (
  provider: string,
  history: readonly Reading[],
  now: number
) => {
  const routes = history.at(-1)?.routes;
  const first = routes?.[0];
  if (
    !first ||
    history.length !== 61 ||
    !natural(now) ||
    !natural(now + 2880 * minute) ||
    !first.model ||
    !provider ||
    !first.windows.some((w) => w.kind === "rate") ||
    !first.windows.some((w) => w.kind === "spend")
  ) {
    return;
  }
  const aliases = new Set(routes.map((r) => r.account));
  if (aliases.size !== routes.length || aliases.has("")) {
    return;
  }
  for (const [i, row] of history.entries()) {
    if (
      row.at !== now - (60 - i) * minute ||
      row.unavailable === true ||
      row.routes.length !== aliases.size ||
      new Set(row.routes.map((r) => r.account)).size !== aliases.size ||
      row.routes.some(
        (r) =>
          !aliases.has(r.account) ||
          r.provider !== provider ||
          r.model !== first.model ||
          !usable(r, row.at)
      )
    ) {
      return;
    }
  }
  return first;
};

type Miss = NonNullable<
  NonNullable<ReturnType<typeof sharedProjection>>["miss"]
>;

// Pause after serving the feasible share. Nothing queues or consumes more,
// and a reset replaces the balance before work at that timestamp.
const analyze = (miss: Miss) => {
  const { tight, budgets } = miss;
  if (budgets.some((row) => row.demand <= 0n)) {
    return;
  }
  const rows = budgets.toSorted((a, b) =>
    a.window.bucket < b.window.bucket
      ? -1
      : Number(a.window.bucket > b.window.bucket)
  );
  const binding = [];
  const required = [];
  let jointAt = miss.at;
  for (const row of rows) {
    if (row.resetAt <= miss.at) {
      return;
    }
    const { bucket, unit, kind } = row.window;
    const { resetAt } = row;
    const residual =
      row.remaining * tight.demand - tight.remaining * row.demand;
    if (residual === 0n) {
      binding.push({ bucket, kind, unit, resetAt });
    }
    if (residual < row.demand * tight.demand) {
      required.push({ bucket, resetAt });
      jointAt = Math.max(jointAt, resetAt);
    }
  }
  const tick = miss.at + Math.ceil((jointAt - miss.at) / minute) * minute;
  const possible = rows.every((r) => r.capacity >= r.demand);
  return {
    firstMissAt: miss.at,
    feasibleShare: Number(tight.remaining) / Number(tight.demand),
    binding,
    required,
    jointAt: possible ? jointAt : null,
    fullMinuteAt: possible && natural(tick) ? tick : null,
  };
};

// Conditional on the supplied single project. No inventory or service verdict.
export const jointRefill = (
  provider: string,
  history: readonly Reading[],
  now: number
) => {
  const route = project(provider, history, now);
  if (!route) {
    return;
  }
  const miss = sharedProjection(provider, history, now)?.miss;
  return miss ? analyze(miss) : undefined;
};

// The caller supplies the complete limits for one independently identified project.
// A bucket reset alone does not establish when the next full minute fits.
export const meteredForecast = (
  provider: string,
  history: readonly Reading[],
  now: number,
  expected: MeteredInventory | null
) => {
  const status = forecast(provider, history, now, expected);
  const first = status.exhaustionAt;
  if (first === null || first <= now) {
    return { status, refill: null };
  }
  const refill = jointRefill(provider, history, now);
  return { status, refill: refill?.firstMissAt === first ? refill : null };
};
