import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { compactCapture } from "./capture-format.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, WindowReading } from "./readings.ts";

export const week = 10_080 * minute;

/** An account of a provider is lost from one reading on. */
export interface Loss {
  readonly provider: string;
  readonly from: number;
  /** The last reading that has it, and the first one after its return. */
  readonly before: Reading | undefined;
  readonly after: Reading | undefined;
}

export interface Balance {
  readonly limit: number;
  /** Unset for a limit whose clock only runs with use. */
  readonly periodMs: number | undefined;
  observedAt: number;
  remaining: number;
  resetAt: number | null;
}

// Nothing is used, so a limit that refills stays whole.
export const passTime = (w: Balance, at: number) => {
  const { periodMs, resetAt } = w;
  if (resetAt !== null && resetAt <= at) {
    w.observedAt = resetAt;
    w.remaining = w.limit;
    w.resetAt =
      periodMs === undefined
        ? null
        : resetAt + periodMs * (1 + Math.floor((at - resetAt) / periodMs));
  }
};

const kindOf = (w: Pick<WindowReading, "claudeWindow" | "periodMs">) =>
  `${w.claudeWindow} ${w.periodMs}`;

// For each kind of limit, the heaviest draw of any account of the provider in
// the week before. An average would miss a loss in the busiest hour, and the
// account's own draws would miss work that had just come to it.
export const heaviestDraws = (
  history: readonly Reading[],
  { from, provider }: Loss
) => {
  const start = (history[from]?.at ?? 0) - week;
  const later = new Map<string, readonly number[]>();
  const heaviest = new Map<string, number>();
  for (let i = from - 1; i >= 0; i -= 1) {
    const row = history[i];
    const source = row && row.at > start ? compactCapture(row) : undefined;
    for (const { s, offset } of source?.pattern.entries ?? []) {
      for (const [j, w] of s.provider === provider ? s.windows.entries() : []) {
        const own = source?.values.slice(
          offset + 2 + 4 * j,
          offset + 4 + 4 * j
        );
        const [seen = 0, left = 0] = own ?? [];
        const [nextSeen = seen, nextLeft = left] = later.get(w.bucket) ?? [];
        if (nextSeen > seen) {
          const draw = (left - nextLeft) / (nextSeen - seen);
          const kind = kindOf(w);
          heaviest.set(kind, Math.max(heaviest.get(kind) ?? 0, draw));
        }
        later.set(w.bucket, [seen, left]);
      }
    }
  }
  return (w: WindowReading) => heaviest.get(kindOf(w)) ?? 0;
};

const read = (row: Reading | undefined, bucket: string) =>
  row?.routes.flatMap((r) => r.windows).find((w) => w.bucket === bucket);

// Somebody may have started just before the loss. Whether the last reading
// shows it or not, the clock of a Claude limit without a date runs from there,
// unless the return knows better.
const cycleEnd = (
  history: readonly Reading[],
  { after, from }: Loss,
  { bucket, limit, observedAt }: WindowReading,
  periodMs: number
) => {
  let first = observedAt;
  for (let i = from - 1; i >= 0; i -= 1) {
    const w = read(history[i], bucket);
    if (w && (w.resetAt !== null || w.remaining === limit)) {
      break;
    }
    first = w?.observedAt ?? first;
  }
  const ends = first + periodMs;
  const shown = after && after.at < ends ? read(after, bucket) : undefined;
  const end = shown ? shown.resetAt : ends;
  const latest = (history[from]?.at ?? 0) + periodMs + RESET_LEAD_MS;
  return end !== null && end <= latest ? end : null;
};

type Fixed = WindowReading & { limit: number; periodMs: number };
const isFixed = (w: WindowReading): w is Fixed =>
  !w.shared && w.cadence === "fixed" && w.limit !== null && w.periodMs !== null;

// Whether unused time leads from a balance to what the return shows.
const leadsTo = (balance: Balance, next: WindowReading, at: number) => {
  const end = { ...balance };
  passTime(end, at);
  return (
    next.remaining <= end.remaining &&
    (end.resetAt === null || end.resetAt === next.resetAt)
  );
};

/** The last known balance of one limit, less `draw` for the time that nobody
 * saw. Undefined where it does not lead to what the account shows on its
 * return. */
export const balanceOf = (
  history: readonly Reading[],
  loss: Loss,
  last: WindowReading,
  draw: number
) => {
  const { after, from } = loss;
  const claude = loss.provider === "claude";
  if (!isFixed(last) || (last.resetAt === null && !claude)) {
    return;
  }
  const { limit, observedAt, periodMs, remaining } = last;
  const resetAt = last.resetAt ?? cycleEnd(history, loss, last, periodMs);
  const clock = claude ? undefined : periodMs;
  const balance = { limit, observedAt, periodMs: clock, remaining, resetAt };
  const next = read(after, last.bucket);
  if (after && !(next && leadsTo(balance, next, after.at))) {
    return;
  }
  if (resetAt === null) {
    return remaining === limit
      ? { balance, certain: true, used: 0 }
      : undefined;
  }
  // In the same cycle, the return shows all that was used.
  const certain = next?.resetAt === resetAt;
  const most = next && certain ? remaining - next.remaining : remaining;
  const time = (history[from]?.at ?? 0) - observedAt;
  const unseen = Math.min(most, Math.ceil(draw * time));
  balance.remaining -= unseen;
  return { balance, certain, used: certain ? most : unseen };
};
