import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { limit as whole } from "./claude-inventory.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { routeKey } from "./replay.ts";
import { renewed } from "./subscription-cycle.ts";

/** How one limit goes on across a gap. */
interface Limit {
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
    ? { fell: last.remaining - next.remaining }
    : undefined;
};

// Captures are due at second one of every minute, also after one that ran late.
const nextDue = (at: number) =>
  Math.floor((at - 1000) / minute) * minute + minute + 1000;

// A limit that ended before the next capture was due would not have been read
// again, gap or not. One that ended later can have been used after its last
// reading, and nobody saw it.
const lostNothing = (end: number, last: WindowReading, readAt: number) =>
  end <= nextDue(readAt) || last.remaining === 0;

const samePlans = (
  before: readonly RouteReading[],
  after: readonly RouteReading[]
) => {
  const keys = new Set(before.map(routeKey));
  return (
    before.length === after.length && after.every((r) => keys.has(routeKey(r)))
  );
};

/** When each limit of a provider ended whose period was over in a gap, by its
 * bucket. Nothing if a limit doesn't go on across the gap, if one can have been
 * used unseen, or if more was used at once than `most`, which is what the reserve
 * leaves on an account. */
export const endsAcross = (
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
  const ends = new Map<string, number>();
  for (const { account, windows } of own) {
    const now = later.find((r) => r.account === account);
    for (const last of windows) {
      const next = now?.windows.find((w) => w.bucket === last.bucket);
      const limit = next && follow(last, next);
      if (!limit || limit.fell > most) {
        return;
      }
      if (limit.end !== undefined) {
        if (!lostNothing(limit.end, last, before.at)) {
          return;
        }
        ends.set(last.bucket, limit.end);
      }
    }
  }
  return ends;
};
