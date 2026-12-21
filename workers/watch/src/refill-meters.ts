import { nextBoundary } from "./calendar.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS, consistentScopes } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

export interface ReadingPair {
  readonly old: WindowReading;
  readonly current: WindowReading;
  readonly debit: number;
  readonly reset: boolean;
  readonly available: boolean;
}

export const routeId = (route: RouteReading) =>
  JSON.stringify(["route", route.account, route.model]);

const comparable = (old: WindowReading, w: WindowReading, cut: number) => {
  if (
    old.limit === null ||
    old.limit !== w.limit ||
    old.shared !== w.shared ||
    old.unit !== w.unit ||
    old.cadence !== w.cadence ||
    old.timeZone !== w.timeZone ||
    old.resetAt === null ||
    w.resetAt === null ||
    old.periodMs === null ||
    w.periodMs === null ||
    old.remaining > old.limit ||
    w.remaining > w.limit
  ) {
    return false;
  }
  if (old.cadence === "fixed" && old.periodMs !== w.periodMs) {
    return false;
  }
  if (old.resetAt === w.resetAt) {
    return old.resetAt > cut;
  }
  if (old.resetAt !== cut || !old.cadence) {
    return false;
  }
  const end =
    old.cadence === "fixed"
      ? cut + old.periodMs
      : nextBoundary(cut, old.cadence, old.timeZone);
  return end === w.resetAt && w.resetAt - cut === w.periodMs;
};

const pair = (
  old: WindowReading,
  w: WindowReading,
  cut: number,
  available: boolean
): ReadingPair | undefined => {
  if (!comparable(old, w, cut) || w.limit === null) {
    return;
  }
  const reset = old.resetAt !== w.resetAt;
  const debit = (reset ? w.limit : old.remaining) - w.remaining;
  if (debit < 0 || !Number.isSafeInteger(debit)) {
    return;
  }
  return { old, current: w, reset, debit, available };
};

const metersFor = (route: RouteReading, prior: RouteReading, cut: number) => {
  const meters: ReadingPair[] = [];
  for (const w of route.windows) {
    if (w.kind !== "quota") {
      continue;
    }
    const old = prior.windows.find(
      (v) => v.bucket === w.bucket && v.kind === "quota"
    );
    if (!old) {
      return;
    }
    const meter = pair(old, w, cut, prior.streams < prior.maxStreams);
    if (!meter) {
      return;
    }
    meters.push(meter);
  }
  return meters;
};

const usable = (row: Reading, provider: string) => {
  const routes = row.routes.filter((r) => r.provider === provider);
  if (
    row.unavailable === true ||
    !consistentScopes(routes) ||
    routes.some(
      (r) =>
        r.unavailable === true ||
        !r.healthy ||
        !r.connected ||
        r.observedAt !== row.at ||
        r.windows.some((w) => w.observedAt !== row.at)
    )
  ) {
    return;
  }
  return routes;
};

// Include every route once. A shared balance cannot distinguish
// models, even if it appears to be idle on one of them.
export const matchedMeters = (
  before: Reading,
  after: Reading,
  provider: string,
  at: number
) => {
  const previous = usable(before, provider);
  const current = usable(after, provider);
  if (
    before.at >= at ||
    after.at < at ||
    !previous ||
    !current ||
    previous.length !== current.length ||
    after.at - before.at >= DEFAULT_MAX_SAMPLE_GAP_MS
  ) {
    return;
  }
  const matches = new Map<RouteReading, ReadingPair[]>();
  const seen = new Set<string>();
  const owners = new Map<string, string>();
  for (const route of current) {
    const id = routeId(route);
    const old = previous.find((r) => routeId(r) === id);
    if (!old || seen.has(id) || old.windows.length !== route.windows.length) {
      return;
    }
    seen.add(id);
    const meters = metersFor(route, old, at);
    if (!meters) {
      return;
    }
    for (const m of meters) {
      const priorModel = owners.get(m.current.bucket);
      if (priorModel !== undefined && priorModel !== route.model) {
        return;
      }
      owners.set(m.current.bucket, route.model);
    }
    matches.set(route, meters);
  }
  return matches;
};
