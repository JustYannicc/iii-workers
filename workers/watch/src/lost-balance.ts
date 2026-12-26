import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { compactCapture } from "./capture-format.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, WindowReading } from "./readings.ts";

export const week = 10_080 * minute;

/** An account of a provider is lost from one reading on. */
export interface Loss {
  readonly provider: string;
  /** The first minute that counts as unseen, and when it was found lost. */
  readonly start: number;
  readonly lostAt: number;
  /** Its very last reading, and the first one after its return. */
  readonly final: Reading | undefined;
  readonly after: Reading | undefined;
}

export interface Balance {
  readonly limit: number;
  /** Unset for a limit whose clock only runs with use. */
  readonly periodMs: number | undefined;
  observedAt: number;
  remaining: number;
  resetAt: number | null;
  /** Use that nobody saw, and the time over which it is spread. */
  unseen: number;
  readonly begins: number;
  readonly ends: number;
}

// Nothing is used, so a limit that refills stays whole.
const passTime = (w: Balance, at: number) => {
  const { periodMs, resetAt } = w;
  if (resetAt !== null && resetAt <= at) {
    w.observedAt = resetAt;
    w.remaining = w.limit;
    w.unseen = 0;
    w.resetAt =
      periodMs === undefined
        ? null
        : resetAt + periodMs * (1 + Math.floor((at - resetAt) / periodMs));
  }
};

/** What a reading at this time shows. No Claude limit has a date before it
 * began. Its unseen use is spread, since one minute of it could be more than an
 * account takes. The others get it at once: planning cannot date use in a
 * minute in which another account refills. */
export const valuesAt = (w: Balance, at: number, observed: number) => {
  passTime(w, at);
  const { begins, ends, limit, periodMs, remaining, resetAt, unseen } = w;
  const observedAt = Math.max(observed, w.observedAt);
  const time = periodMs === undefined ? ends - begins : 1;
  const part = Math.min(1, Math.max(0, (at - begins) / time));
  const early = remaining === limit && observedAt + RESET_LEAD_MS < begins;
  const date = early ? -1 : (resetAt ?? -1);
  return [observedAt, remaining - Math.ceil(unseen * part), 0, date];
};

const kindOf = (w: Pick<WindowReading, "claudeWindow" | "periodMs">) =>
  `${w.claudeWindow} ${w.periodMs}`;

// For each kind of limit, the heaviest draw of any account of the provider in
// the week before. An average would miss a loss in the busiest hour, and the
// account's own draws would miss work that had just come to it.
export const heaviestDraws = (
  history: readonly Reading[],
  { start, provider }: Loss
) => {
  const since = (history[start]?.at ?? 0) - week;
  const later = new Map<string, readonly number[]>();
  const heaviest = new Map<string, number>();
  for (let i = start - 1; i >= 0; i -= 1) {
    const row = history[i];
    const source = row && row.at > since ? compactCapture(row) : undefined;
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

type Fixed = WindowReading & { limit: number; periodMs: number };
const isFixed = (w: WindowReading): w is Fixed =>
  !w.shared && w.cadence === "fixed" && w.limit !== null && w.periodMs !== null;

// Which cycle the limit stood in. Somebody may have started just before the
// loss. Whether the last reading shows it or not, the clock of a Claude limit
// without a date runs from there, unless the return knows better.
const cycleOf = (
  history: readonly Reading[],
  { after, lostAt, start }: Loss,
  { bucket, limit, observedAt, periodMs, remaining, resetAt }: Fixed,
  begun: boolean
) => {
  if (resetAt !== null) {
    return { idle: false, opened: observedAt, resetAt };
  }
  let first = observedAt;
  for (let i = start - 1; i >= 0; i -= 1) {
    const w = read(history[i], bucket);
    if (w && (w.resetAt !== null || w.remaining === limit)) {
      break;
    }
    first = w?.observedAt ?? first;
  }
  const ends = first + periodMs;
  const shown = after && after.at < ends ? read(after, bucket) : undefined;
  const idle = !shown && remaining === limit;
  const end = shown ? shown.resetAt : ends;
  return end === null ||
    end > lostAt + periodMs + RESET_LEAD_MS ||
    (idle && !begun)
    ? { idle, opened: observedAt, resetAt: null }
    : { idle, opened: end - periodMs, resetAt: end };
};

// Whether unused time leads from a balance to what the return shows.
const leadsTo = (balance: Balance, next: WindowReading, at: number) => {
  const end = { ...balance };
  passTime(end, at);
  return (
    next.remaining <= end.remaining &&
    (end.resetAt === null || end.resetAt === next.resetAt)
  );
};

// The use before the loss: at the pool's heaviest rate, or what the hidden
// minutes show if that is more. A refill starts it anew.
const unseenUse = (last: Fixed, { final, lostAt }: Loss, draw: number) => {
  const shown = read(final, last.bucket);
  const same = last.resetAt === null || last.resetAt === shown?.resetAt;
  const from = same ? last.remaining : last.limit;
  const drawn = Math.ceil(draw * (lostAt - last.observedAt));
  return Math.max(drawn, from - (shown?.remaining ?? from));
};

/** The last known balance of one limit, less `draw` for the time that nobody
 * saw. Undefined where it does not lead to what the account shows on its
 * return. */
export const balanceOf = (
  history: readonly Reading[],
  loss: Loss,
  last: WindowReading,
  draw: number,
  begun: boolean
) => {
  const { after, lostAt } = loss;
  const claude = loss.provider === "claude";
  if (!isFixed(last) || (last.resetAt === null && !claude)) {
    return;
  }
  const { limit, observedAt, periodMs, remaining } = last;
  const { idle, opened, resetAt } = cycleOf(history, loss, last, begun);
  const balance = {
    begins: Math.min(opened, lostAt - 1),
    ends: lostAt,
    limit,
    observedAt,
    periodMs: claude ? undefined : periodMs,
    remaining,
    resetAt,
    unseen: 0,
  };
  const next = read(after, last.bucket);
  if (
    (resetAt === null && remaining < limit) ||
    (after && !(next && leadsTo(balance, next, after.at)))
  ) {
    return;
  }
  // In the same cycle, the return shows all that was used.
  const certain = next?.resetAt === resetAt;
  const most = next && certain ? remaining - next.remaining : remaining;
  if (resetAt !== null) {
    balance.unseen = Math.min(most, unseenUse(last, loss, draw));
  }
  return { balance, certain, idle, used: certain ? most : balance.unseen };
};
