import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import {
  compactCapture,
  patternOf,
  withoutAccounts,
} from "./capture-format.ts";
import { noReset, session } from "./claude-inventory.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, RouteReading } from "./readings.ts";
import { renewed } from "./subscription-cycle.ts";

type Slot = Pick<RouteReading, "account" | "connected" | "provider"> & {
  readonly windows: readonly Pick<
    RouteReading["windows"][number],
    "claudeWindow"
  >[];
};

// Some Claude seats have a five-hour limit and a week for single models, but
// none for all of them. Without any limit, an account was not read.
const isWeekless = ({ connected, provider, windows }: Slot) => {
  const names = new Set(windows.map((w) => w.claudeWindow));
  return (
    provider === "claude" &&
    connected &&
    names.has("five_hour") &&
    !names.has("seven_day") &&
    names.size > 1
  );
};

// A month of minutes repeats a few layouts, and they already say it.
interface Layout {
  readonly accounts: readonly string[];
  readonly weekless: readonly string[];
  /** The accounts that were read. */
  readonly read: ReadonlySet<string>;
}
const known = new WeakMap<object, Layout>();
const layoutOf = (slots: readonly Slot[]): Layout => {
  const claude = slots.filter((s) => s.provider === "claude");
  const read = claude.flatMap((s) =>
    s.connected && s.windows.length > 0 ? [s.account] : []
  );
  return {
    accounts: claude.map((s) => s.account),
    read: new Set(read),
    weekless: claude.flatMap((s) => (isWeekless(s) ? [s.account] : [])),
  };
};
const layoutIn = (row: Reading) => {
  const pattern = patternOf(row);
  if (!pattern) {
    return layoutOf(row.routes);
  }
  const layout =
    known.get(pattern) ?? layoutOf(pattern.entries.map(({ s }) => s));
  known.set(pattern, layout);
  return layout;
};

// For how long an account may go unread before the others may do its work.
const longestUnread = 60 * minute;

/** The plan counts in weeks, and nothing tells what a session of a seat
 * without one is worth in those. So it leaves such an account out of every
 * reading, with its use. The figures of the others hold while the seat does its
 * share. Once it is gone, the Claude weeks in which it did count no more. */
export const keepApart = (readings: readonly Reading[]) => {
  const seats = new Set(readings.flatMap((row) => layoutIn(row).weekless));
  // A failed capture says nothing about any account.
  const last = readings.findLast((row) => row.unavailable !== true);
  if (seats.size === 0 || !last) {
    return { others: true, rows: readings, seats: new Set<string>() };
  }
  const now = last.routes.filter((r) => r.provider === "claude");
  const apart = new Set<string>();
  let until = 0;
  for (const seat of seats) {
    const seen = readings.findLast((row) => layoutIn(row).read.has(seat));
    const at = seen?.at ?? 0;
    if (
      last.at - at < longestUnread &&
      now.some((r) => r.account === seat && r.connected)
    ) {
      apart.add(seat);
    } else {
      until = Math.max(until, at);
    }
  }
  // Without another Claude account there is nothing to plan with.
  const others = apart.size === 0 || now.some((r) => !apart.has(r.account));
  const all = new Set(readings.flatMap((row) => layoutIn(row).accounts));
  const before = withoutAccounts("claude", all);
  const after = withoutAccounts("claude", others ? apart : new Set());
  return {
    others,
    rows: readings.map((row) => (row.at <= until ? before : after)(row)),
    /** The accounts kept apart. */
    seats: apart,
  };
};

// The five-hour limits of the Claude accounts in one reading.
const sessionsIn = (row: Reading) => {
  const capture = compactCapture(row);
  return (capture?.pattern.entries ?? []).flatMap(({ s, offset }) =>
    s.windows.flatMap(({ bucket, claudeWindow, limit, periodMs }, i) => {
      if (s.provider !== "claude" || claudeWindow !== "five_hour") {
        return [];
      }
      const at = offset + 2 + 4 * i;
      const [observedAt = 0, left = 0, , reset = noReset] =
        capture?.values.slice(at, at + 4) ?? [];
      return {
        account: s.account,
        bucket,
        left,
        limit: limit ?? 0,
        observedAt,
        periodMs: periodMs ?? session,
        resetAt: reset === noReset ? null : reset,
      };
    })
  );
};
type Session = ReturnType<typeof sessionsIn>[number];

/** The most and the least that was left in these five hours so far. */
interface Counted extends Session {
  readonly low: number;
  readonly most: number;
}

// Whether another five hours began between two readings. An unused limit has no
// date, so its first one tells whether they began since. It can lie up to a
// minute late.
const begunSince = (last: Session, next: Session) =>
  last.resetAt === null
    ? next.resetAt !== null &&
      next.resetAt - next.periodMs > last.observedAt + RESET_LEAD_MS
    : renewed(last.resetAt, next);

interface Week {
  readonly from: number;
  readonly to: number;
}

/** How much the seats kept apart did for each unit of the others' work, in the
 * week in which that was most. Only the five-hour limit counts the work of
 * both, as if a session were worth the same on each. Infinite where nothing
 * tells. */
export const seatShare = (
  readings: readonly Reading[],
  seats: ReadonlySet<string>,
  weeks: readonly Week[]
) => {
  const shares = weeks.flatMap(({ from, to }) => {
    let [own, others] = [0, 0];
    let read = false;
    const open = new Map<string, Counted>();
    for (const row of readings) {
      const sessions = row.at >= from && row.at < to ? sessionsIn(row) : [];
      for (const next of sessions) {
        const { account, bucket, left, limit } = next;
        const last = open.get(bucket);
        const same = last && !begunSince(last, next) ? last : undefined;
        const most = Math.max(left, same?.most ?? (last ? limit : left));
        // A booking that has finished lowers a balance until the next answer
        // knows the real use, and a rise takes that back. The others get only
        // the use that the next reading confirms, the seats all of it.
        const seat = seats.has(account);
        const low = seat ? left : Math.max(left, same?.left ?? most);
        const used = most - low - (same ? same.most - same.low : 0);
        open.set(bucket, { ...next, low, most });
        own += seat ? used : 0;
        others += seat ? 0 : used;
        read ||= seat;
      }
    }
    // A week without any use tells nothing.
    return read && own + others > 0 ? [own / others] : [];
  });
  return shares.length > 0 ? Math.max(...shares) : Infinity;
};
