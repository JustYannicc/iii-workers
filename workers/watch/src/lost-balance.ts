import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { compactCapture } from "./capture-format.ts";
import { accountKey } from "./capture-layout.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, WindowReading } from "./readings.ts";

export const week = 10_080 * minute;

/** An account of a provider is lost from one reading on. */
export interface Loss {
  readonly provider: string;
  readonly key: string;
  /** The first minute that counts as unseen, and when it was found lost. */
  readonly start: number;
  readonly from: number;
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
  readonly opened: number;
  readonly ends: number;
  /** What it was until it refilled, if that was just before the loss. */
  readonly before: WindowReading | undefined;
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
  const { before, ends, limit, opened, periodMs, remaining, resetAt } = w;
  if (before && at < (before.resetAt ?? 0)) {
    return [
      Math.max(observed, before.observedAt),
      before.remaining,
      0,
      before.resetAt ?? -1,
    ];
  }
  const observedAt = Math.max(observed, w.observedAt);
  if (remaining === limit && observedAt + RESET_LEAD_MS < opened) {
    return [observedAt, limit, 0, -1];
  }
  const begins = Math.min(opened, ends - 1);
  const time = periodMs === undefined ? ends - begins : 1;
  const part = Math.min(1, Math.max(0, (at - begins) / time));
  const left = remaining - Math.ceil(w.unseen * part);
  return [observedAt, left, 0, resetAt ?? -1];
};

type Term = Pick<WindowReading, "bucket" | "claudeWindow" | "periodMs">;
const kindOf = (w: Term) => `${w.claudeWindow} ${w.periodMs}`;

// For each kind of limit, the heaviest draw of any account of the provider in
// the week before. An average would miss a loss in the busiest hour, and the
// account's own draws would miss work that had just come to it. The minutes
// that count as unseen stay so, those of the other lost accounts too.
export const heaviestDraws = (
  history: readonly Reading[],
  { start, provider }: Loss,
  losses: readonly Loss[]
) => {
  const since = (history[start]?.at ?? 0) - week;
  const later = new Map<string, readonly [seen: number, left: number]>();
  const heaviest = new Map<string, number>();
  const add = (w: Term, seen: number, left: number) => {
    const [nextSeen, nextLeft] = later.get(w.bucket) ?? [seen, left];
    if (nextSeen > seen) {
      const draw = (left - nextLeft) / (nextSeen - seen);
      const kind = kindOf(w);
      heaviest.set(kind, Math.max(heaviest.get(kind) ?? 0, draw));
    }
    later.set(w.bucket, [seen, left]);
  };
  for (let i = start - 1; i >= 0; i -= 1) {
    const row = history[i];
    const source = row && row.at > since ? compactCapture(row) : undefined;
    const hidden = losses.filter((loss) => loss.start <= i && i < loss.from);
    for (const { s, offset } of source?.pattern.entries ?? []) {
      if (s.provider !== provider) {
        continue;
      }
      const unseen = hidden.some((loss) => loss.key === accountKey(s));
      for (const [j, w] of s.windows.entries()) {
        const at = offset + 2 + 4 * j;
        if (unseen) {
          later.delete(w.bucket);
        } else {
          add(w, source?.values[at] ?? 0, source?.values[at + 1] ?? 0);
        }
      }
    }
  }
  return (w: Term) => heaviest.get(kindOf(w)) ?? 0;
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
    return { opened: observedAt, resetAt };
  }
  // The return shows which cycle ran at the loss, if one did.
  const end = read(after, bucket)?.resetAt ?? null;
  if (end !== null && end - periodMs <= lostAt + RESET_LEAD_MS) {
    return { opened: end - periodMs, resetAt: end };
  }
  let first = observedAt;
  for (let i = start - 1; i >= 0; i -= 1) {
    const w = read(history[i], bucket);
    if (w && (w.resetAt !== null || w.remaining === limit)) {
      break;
    }
    first = w?.observedAt ?? first;
  }
  const none = after ? after.at < first + periodMs : false;
  return none || (remaining === limit && !begun)
    ? { opened: observedAt, resetAt: null }
    : { opened: first, resetAt: first + periodMs };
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
// minutes show if that is more. A refill starts it anew. Without a rate, none.
const unseenUse = (last: Fixed, { final, lostAt }: Loss, draw?: number) => {
  if (draw === undefined) {
    return 0;
  }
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
  draw: number | undefined,
  begun: boolean
) => {
  const { after, lostAt } = loss;
  const claude = loss.provider === "claude";
  if (!isFixed(last) || (last.resetAt === null && !claude)) {
    return;
  }
  const { limit, periodMs } = last;
  const refill =
    last.resetAt !== null && last.resetAt <= lostAt ? last.resetAt : undefined;
  // Such a limit is a new one from its refill on.
  const own =
    refill === undefined
      ? last
      : {
          ...last,
          observedAt: refill,
          remaining: limit,
          resetAt: claude ? null : refill + periodMs,
        };
  const { observedAt, remaining } = own;
  const { opened, resetAt } = cycleOf(history, loss, own, begun);
  const balance = {
    before: refill === undefined ? undefined : last,
    ends: lostAt,
    limit,
    observedAt,
    opened,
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
  return { balance, certain, used: certain ? most : balance.unseen };
};
