import { nextBoundary } from "./calendar.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

export const minute = 60_000;
export const quarter = 15 * minute;
export const boundary = (at: number) => Math.floor(at / quarter) * quarter;

// The same range selects closes in SQL and in the pure view.
const replayLength = 48 * 60 * minute;
export const firstClose = (now: number) =>
  boundary(now) - replayLength + quarter;

// A month of observations can share a single civil boundary. Resolve it
// once per read, while still checking the individual observation times.
type Calendar = Map<string, number | null>;
const calendarEnd = (
  start: number,
  cadence: "calendar_day" | "calendar_month",
  zone: string | undefined,
  calendar: Calendar
) => {
  const key = JSON.stringify([start, cadence, zone]);
  const cached = calendar.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const end = nextBoundary(start, cadence, zone);
  calendar.set(key, end);
  return end;
};

const reset = (window: WindowReading, calendar: Calendar) => {
  const { resetAt, periodMs, cadence, observedAt, timeZone } = window;
  if (resetAt === null || periodMs === null || periodMs <= 0 || !cadence) {
    return null;
  }
  const start = resetAt - periodMs;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > observedAt ||
    (cadence !== "fixed" &&
      calendarEnd(start, cadence, timeZone, calendar) !== resetAt)
  ) {
    return null;
  }
  return start;
};

// A change in cycle state must never change the age limit.
const fresh = (observedAt: number, at: number, through: number) =>
  observedAt <= at && through - observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

const connected = (route: RouteReading, at: number, through: number) =>
  route.connected &&
  route.unavailable !== true &&
  fresh(route.observedAt, at, through);

export const calendarResetAt = (
  routes: readonly RouteReading[],
  at: number,
  now: number
) => {
  const calendar: Calendar = new Map();
  let next = Number.POSITIVE_INFINITY;
  for (const route of routes) {
    if (!connected(route, at, now)) {
      continue;
    }
    for (const w of route.windows) {
      if (
        (w.cadence === "calendar_day" || w.cadence === "calendar_month") &&
        fresh(w.observedAt, at, now) &&
        w.resetAt !== null &&
        w.resetAt > now &&
        reset(w, calendar) !== null
      ) {
        next = Math.min(next, w.resetAt);
      }
    }
  }
  return Number.isFinite(next) ? boundary(next) : null;
};

const severity = { ok: 0, unknown: 1, tight: 2, exhausted: 3 };
type Candidate = keyof typeof severity;
const worse = (a: Candidate, b: Candidate) =>
  severity[a] >= severity[b] ? a : b;

const idle = (w: WindowReading, end: number) =>
  w.cadence === "fixed" && (w.resetAt === null || w.resetAt <= end);

const activePressure = (
  limit: number,
  remaining: number,
  elapsed: number,
  timeLeft: number,
  adverse: boolean
): Candidate => {
  if (remaining === 0) {
    return "exhausted";
  }
  // At cycle start no rate exists yet. Any positive balance counts
  // as available, so a first draw cannot remove this account.
  if (elapsed === 0 || remaining === limit) {
    return "ok";
  }
  const draw = BigInt(limit - remaining);
  const stock = BigInt(remaining) * BigInt(elapsed);
  const untilReset = BigInt(timeLeft);
  // T = stock / draw. Compare before division, including the 5/4 exit margin.
  const shortfall = stock < draw * untilReset;
  if (shortfall && stock <= draw * BigInt(minute)) {
    return "exhausted";
  }
  const enter = shortfall && stock <= draw * BigInt(48 * 60 * minute);
  const hold =
    adverse &&
    stock <= draw * BigInt(60 * 60 * minute) &&
    4n * stock <= 5n * draw * untilReset;
  return enter || hold ? "tight" : "ok";
};

// Only missing or invalid evidence leaves a window without a projection.
const pressure = (
  w: WindowReading,
  at: number,
  end: number,
  adverse: boolean,
  calendar: Calendar
): Candidate | undefined => {
  const { limit, remaining, resetAt, observedAt } = w;
  if (
    !fresh(observedAt, at, end) ||
    remaining < 0 ||
    (limit !== null && (limit <= 0 || remaining > limit))
  ) {
    return;
  }
  // Idle fixed windows need a fresh capability check but no live balance.
  if (idle(w, end)) {
    return "ok";
  }
  const start = reset(w, calendar);
  if (
    start === null ||
    end - start > 36 * 86_400_000 ||
    resetAt === null ||
    resetAt < observedAt ||
    limit === null
  ) {
    return;
  }
  // A verified calendar reset between the observation and the close
  // replenishes the window even if the last balance was empty.
  if (resetAt <= end) {
    return "ok";
  }
  return activePressure(limit, remaining, end - start, resetAt - end, adverse);
};

// Each close owns its inventory and cycle boundaries. Replaying against
// a later capture would reveal the minute a first-use window expired.
export const projection = (
  provider: string,
  close: Reading | undefined,
  end: number,
  adverse: boolean,
  calendar: Calendar
) => {
  if (!close || close.unavailable === true) {
    return;
  }
  const worst = new Map<string, Candidate>();
  let hasEvidence = false;
  for (const r of close.routes) {
    if (r.provider !== provider) {
      continue;
    }
    let rank = worst.get(r.account) ?? "ok";
    if (!connected(r, close.at, end) || r.windows.length === 0) {
      rank = worse(rank, "unknown");
    } else {
      for (const w of r.windows) {
        const candidate = pressure(w, close.at, end, adverse, calendar);
        if (candidate !== undefined) {
          hasEvidence = true;
        }
        rank = worse(rank, candidate ?? "unknown");
      }
    }
    worst.set(r.account, rank);
  }
  // Only complete evidence loss bypasses confirmation. Ranking can
  // produce "unknown" from a fresh exhausted account beside an offline one.
  if (!hasEvidence) {
    return;
  }
  const ranks = new Set(worst.values());
  if (ranks.has("ok")) {
    return "ok";
  }
  if (ranks.has("tight")) {
    return "tight";
  }
  return ranks.has("unknown") ? "unknown" : "exhausted";
};
