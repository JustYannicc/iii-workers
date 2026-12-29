import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { leftIn } from "./capture-format.ts";
import { accountKey } from "./capture-layout.ts";
import { limit as whole, limitName } from "./claude-inventory.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";
import { routeKey } from "./replay.ts";
import { renewed } from "./subscription-cycle.ts";

// Providers answer in whole percents.
const point = whole / 100;
// Below this, whole percents say too little about what one of them cost.
const leastForRatio = 2 * point;
/** The readings of one provider around a gap, by their place. */
export interface Edges {
  readonly from: number;
  readonly to: number;
}

/** How one limit goes on across a gap. */
interface Limit {
  readonly last: WindowReading;
  readonly next: WindowReading;
  readonly name: string | undefined;
  /** What it lost, since the gap began or since its new period did. */
  readonly fell: number;
  /** When its period ended in the gap. */
  readonly end?: number;
}

/** A limit, and what its period took at its end that no reading showed. */
export type Proven = Limit & { readonly unseen: number };

const follow = (
  provider: string,
  last: WindowReading,
  next: WindowReading
): Limit | undefined => {
  const { periodMs, resetAt } = last;
  if (periodMs === null || next.observedAt < last.observedAt) {
    return;
  }
  const own = { last, name: limitName(provider, last), next };
  if (resetAt !== null && renewed(resetAt, { ...next, periodMs })) {
    return {
      ...own,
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
    ? { ...own, fell: last.remaining - next.remaining }
    : undefined;
};

// Every request draws on five hours and on the common week. The finer one of
// them comes first.
const witnessOf = (own: Limit, limits: readonly Limit[]) => {
  const find = (wanted: string) =>
    limits.find(
      ({ end, name }) =>
        name === wanted && name !== own.name && end === undefined
    );
  return find("five_hour") ?? find("seven_day");
};

// A balance that rose was refilled.
const fall = (from: number, to: number) => (to > from ? whole : from) - to;

/** What a limit lost in its period, and what the other one lost in the same
 * minutes. */
const lostTogether = (
  rows: readonly Reading[],
  through: number,
  key: string,
  own: Limit,
  other: Limit
) => {
  const { bucket, periodMs, resetAt } = own.last;
  const since = (resetAt ?? 0) - (periodMs ?? 0);
  const leftAt = (row: Reading) => {
    const left = leftIn(row, key);
    const find = (name: string) =>
      left.find((w) => w.bucket === name)?.remaining;
    return [find(bucket), find(other.last.bucket)] as const;
  };
  let [mine, others] = [0, 0];
  let later: readonly [number, number] | undefined;
  for (let i = through; i >= 0; i -= 1) {
    const row = rows[i];
    if (!row) {
      break;
    }
    const [left, right] = leftAt(row);
    if (left === undefined || right === undefined) {
      continue;
    }
    if (later) {
      // The first reading before the period had nothing of it.
      const fell = fall(row.at < since ? whole : left, later[0]);
      if (fell > 0) {
        mine += fell;
        others += fall(right, later[1]);
      }
    }
    if (row.at < since) {
      break;
    }
    later = [left, right];
  }
  return { mine, others };
};

// Nobody saw what a period took between its last reading and its end. Another
// limit of the same account that went on did lose it. The two are percentages
// of different ceilings, and this is the only place that converts one into the
// other: for one account, within one period, and only to add use.
const unseenIn = (
  rows: readonly Reading[],
  through: number,
  key: string,
  own: Limit,
  limits: readonly Limit[]
) => {
  if (own.end === undefined) {
    return 0;
  }
  const other = witnessOf(own, limits);
  if (!other) {
    return;
  }
  if (other.fell === 0) {
    return 0;
  }
  const { mine, others } = lostTogether(rows, through, key, own, other);
  if (others < leastForRatio) {
    return;
  }
  const most = (other.fell * (mine + point)) / (others - point);
  return Math.min(own.last.remaining, Math.ceil(most));
};
export const routesOf = (row: Reading, provider: string) =>
  row.routes.filter((r) => r.provider === provider);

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
 * one of them doesn't, or if more was used at once than `most`, which is what
 * the reserve leaves on an account. */
export const limitsAcross = (
  rows: readonly Reading[],
  provider: string,
  { from, to }: Edges,
  most: number
) => {
  const [first, second] = [rows[from], rows[to]];
  const before = first ? routesOf(first, provider) : [];
  const after = second ? routesOf(second, provider) : [];
  if (!samePlans(before, after)) {
    return;
  }
  const proven = new Map<string, Proven>();
  for (const routes of Map.groupBy(before, accountKey).values()) {
    const [route] = routes;
    const now = after.find((r) => r.account === route?.account);
    if (!route || !now) {
      return;
    }
    const limits: Limit[] = [];
    for (const last of route.windows) {
      const next = now.windows.find((w) => w.bucket === last.bucket);
      const own = next && follow(provider, last, next);
      if (!own || own.fell > most) {
        return;
      }
      limits.push(own);
    }
    for (const own of limits) {
      const unseen = unseenIn(rows, from, accountKey(route), own, limits);
      if (
        unseen === undefined ||
        unseen > most ||
        // No instant is left in which it could count.
        (unseen > 0 && (own.end ?? 0) - 1 <= (first?.at ?? 0))
      ) {
        return;
      }
      proven.set(own.last.bucket, { ...own, unseen });
    }
  }
  return proven;
};
