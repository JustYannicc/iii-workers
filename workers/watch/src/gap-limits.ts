import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { limit as whole } from "./claude-inventory.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { routeKey } from "./replay.ts";
import { renewed } from "./subscription-cycle.ts";

/** How one limit goes on across a gap. */
export interface Limit {
  readonly last: WindowReading;
  readonly next: WindowReading;
  /** What it lost, since the gap began or since its new period did. */
  readonly fell: number;
  /** When its period ended in the gap. */
  readonly end?: number;
}

export const routesOf = (row: Reading, provider: string) =>
  row.routes.filter((r) => r.provider === provider);

const follow = (
  last: WindowReading,
  next: WindowReading
): Limit | undefined => {
  const { periodMs, resetAt } = last;
  if (periodMs === null || next.observedAt < last.observedAt) {
    return;
  }
  if (resetAt !== null && renewed(resetAt, { ...next, periodMs })) {
    return {
      end: Math.min(resetAt, next.observedAt),
      fell: whole - next.remaining,
      last,
      next,
    };
  }
  // Use without a date yet belongs to the first one that comes.
  const goesOn =
    resetAt === null
      ? last.remaining === whole ||
        next.resetAt === null ||
        next.resetAt - periodMs <= last.observedAt + RESET_LEAD_MS
      : next.resetAt === resetAt;
  return goesOn && next.remaining <= last.remaining
    ? { fell: last.remaining - next.remaining, last, next }
    : undefined;
};

// The next capture would have come a minute after the last one. A limit that ended
// before that would not have been read again, gap or not. One that ended later can
// have been used after its last reading, and nobody saw it.
const lostNothing = ({ end, last }: Limit, readAt: number) =>
  end === undefined || end - readAt <= minute || last.remaining === 0;

const samePlans = (
  before: readonly RouteReading[],
  after: readonly RouteReading[]
) => {
  const keys = new Set(before.map(routeKey));
  return (
    keys.size === before.length &&
    before.length === after.length &&
    after.every((r) => keys.has(routeKey(r)))
  );
};

/** How each limit of a provider goes on across a gap, by its bucket. Nothing if
 * one of them doesn't, if one can have been used unseen, or if more was used at
 * once than `most`, which is what the reserve leaves on an account. */
export const limitsAcross = (
  provider: string,
  before: Reading,
  after: Reading,
  most: number
) => {
  const own = routesOf(before, provider);
  const later = routesOf(after, provider);
  if (!samePlans(own, later)) {
    return;
  }
  const limits = new Map<string, Limit>();
  for (const { account, windows } of own) {
    const now = later.find((r) => r.account === account);
    for (const last of windows) {
      const next = now?.windows.find((w) => w.bucket === last.bucket);
      const limit = next && follow(last, next);
      if (!limit || limit.fell > most || !lostNothing(limit, before.at)) {
        return;
      }
      limits.set(last.bucket, limit);
    }
  }
  return limits;
};
