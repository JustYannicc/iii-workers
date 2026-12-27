import { resetLead } from "pool-routing/claude-windows";

import { nextBoundary } from "./calendar.ts";
import {
  claudeAlternatives,
  hasClaudeWeek,
  lacksClaudeWeek,
} from "./claude-weeks.ts";
import { consistentOwnership, DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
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

const reset = (window: WindowReading, calendar: Calendar, lead: number) => {
  const { resetAt, periodMs, cadence, observedAt, timeZone } = window;
  if (resetAt === null || periodMs === null || periodMs <= 0 || !cadence) {
    return null;
  }
  const start = resetAt - periodMs;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > observedAt + (cadence === "fixed" ? lead : 0) ||
    (cadence !== "fixed" &&
      calendarEnd(start, cadence, timeZone, calendar) !== resetAt)
  ) {
    return null;
  }
  return Math.min(start, observedAt);
};

// A change in cycle state must never change the age limit.
const fresh = (observedAt: number, at: number, through: number) =>
  observedAt <= at && through - observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

const connected = (route: RouteReading, at: number, through: number) =>
  route.connected &&
  route.unavailable !== true &&
  fresh(route.observedAt, at, through);

const severity = { ok: 0, unknown: 1, tight: 2, exhausted: 3 };
type Candidate = keyof typeof severity;
const worse = (a: Candidate, b: Candidate) =>
  severity[a] >= severity[b] ? a : b;

const idle = (w: WindowReading, end: number) =>
  w.cadence === "fixed" && w.resetAt !== null && w.resetAt <= end;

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
  calendar: Calendar,
  lead: number
): Candidate | undefined => {
  const { cadence, limit, remaining, resetAt, observedAt } = w;
  if (
    !fresh(observedAt, at, end) ||
    remaining < 0 ||
    (limit !== null && (limit <= 0 || remaining > limit))
  ) {
    return;
  }
  // A missing fixed reset confirms the reported balance, but gives no
  // future refill time.
  if (cadence === "fixed" && resetAt === null) {
    if (limit === null || !Number.isSafeInteger(remaining)) {
      return;
    }
    return remaining === 0 ? "exhausted" : "ok";
  }
  // Idle fixed windows need a fresh capability check but no live balance.
  if (idle(w, end)) {
    return "ok";
  }
  const start = reset(w, calendar, lead);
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

const hasAlternative = (
  routes: readonly RouteReading[],
  worst: ReadonlyMap<string, Candidate>,
  at: number,
  end: number
) => {
  const accounts = routes.filter((r) => r.provider === "claude");
  if (!consistentOwnership(accounts)) {
    return false;
  }
  for (const [account, models] of Map.groupBy(accounts, (r) => r.account)) {
    if (
      worst.get(account) === "exhausted" &&
      claudeAlternatives(models, at, end).length > 0
    ) {
      return true;
    }
  }
  return false;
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
  const { routes } = close;
  for (const r of routes) {
    if (r.provider !== provider) {
      continue;
    }
    let rank = worst.get(r.account) ?? "ok";
    if (
      !connected(r, close.at, end) ||
      r.windows.length === 0 ||
      !(hasClaudeWeek(r) || lacksClaudeWeek(r))
    ) {
      rank = worse(rank, "unknown");
    } else {
      for (const w of r.windows) {
        const candidate = pressure(
          w,
          close.at,
          end,
          adverse,
          calendar,
          resetLead(r)
        );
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
  if (provider === "claude" && hasAlternative(routes, worst, close.at, end)) {
    return "limited";
  }
  return ranks.has("unknown") ? "unknown" : "exhausted";
};
