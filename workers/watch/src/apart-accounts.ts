import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import {
  compactCapture,
  patternOf,
  withoutAccounts,
} from "./capture-format.ts";
import { noReset, session } from "./claude-inventory.ts";
import { lacksClaudeWeek } from "./claude-weeks.ts";
import { minute } from "./page-quarters.ts";
import type { Reading, RouteReading } from "./readings.ts";
import { confirmingMinutes, mostAbove, sameDate } from "./settled-balances.ts";

type Slot = Parameters<typeof lacksClaudeWeek>[0] &
  Pick<RouteReading, "account">;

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
    weekless: claude.flatMap((s) => (lacksClaudeWeek(s) ? [s.account] : [])),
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

interface Counted extends Session {
  /** What was left in the same reading as it was stored. */
  readonly stored: number;
  /** Down to where the use of another account is counted. */
  readonly confirmed: number;
  /** What the readings of the last minutes left, oldest first. */
  readonly recent: readonly Session[];
  /** The five hours before these. */
  readonly earlier?: Counted | undefined;
}

// Whether another five hours began between two readings. A balance that
// bookings cannot explain rises only then, and so does a date that goes away or
// moves. An unused limit has no date, so its first one tells whether they began
// since. It can lie up to a minute late.
const begunSince = (last: Session, next: Session) => {
  if (next.left > last.left) {
    return true;
  }
  if (last.resetAt === null) {
    return (
      next.resetAt !== null &&
      next.resetAt - next.periodMs > last.observedAt + RESET_LEAD_MS
    );
  }
  return !sameDate(last.resetAt, next.resetAt);
};

interface Week {
  readonly from: number;
  readonly to: number;
}

// The seats get all their use, bookings included. A limit that is whole again,
// or has much more left than before, was refilled, also before its date.
const usedBySeat = (last: Counted | undefined, next: Session, left: number) => {
  if (!last) {
    return 0;
  }
  const refilled =
    last.stored < left &&
    (left === next.limit || left - last.stored > next.limit * mostAbove);
  return (begunSince(last, next) || refilled ? next.limit : last.stored) - left;
};

const minutesApart = (last: Session, next: Session) =>
  (next.observedAt - last.observedAt) / minute;

// One odd answer can look like other five hours. Those before go on when their
// date and balance are back within minutes.
const goingOn = (last: Counted | undefined, next: Session) => {
  const earlier = last?.earlier;
  if (
    earlier &&
    minutesApart(earlier, next) <= confirmingMinutes &&
    !begunSince(earlier, next)
  ) {
    return earlier;
  }
  return last && !begunSince(last, next) ? last : undefined;
};

// Bookings still lower the last readings of a session. So the others get only
// the use that five more minutes confirm. What a new session had used in its
// first reading is left out: if it was none after all, it would count twice.
const confirmedOf = (last: Counted | undefined, next: Session) => {
  const same = goingOn(last, next);
  const before = same?.confirmed ?? next.left;
  const recent = [...(same?.recent ?? []), next];
  const place = recent.findLastIndex(
    (r) => minutesApart(r, next) >= confirmingMinutes
  );
  const confirmed = recent[place]?.left ?? before;
  return {
    confirmed,
    earlier: same ? same.earlier : last && { ...last, earlier: undefined },
    recent: recent.slice(Math.max(0, place)),
    used: before - confirmed,
  };
};

/** How much the seats kept apart did for each unit of the others' work, in the
 * week in which that was most. Only the five-hour limit counts the work of
 * both, as if a session were worth the same on each. Infinite where nothing
 * tells. `settled` has the same readings as `captured`. */
export const seatShare = (
  { captured, settled }: Record<"captured" | "settled", readonly Reading[]>,
  seats: ReadonlySet<string>,
  weeks: readonly Week[]
) => {
  const shares = weeks.flatMap(({ from, to }) => {
    let [own, others] = [0, 0];
    let read = false;
    const open = new Map<string, Counted>();
    for (const [index, row] of settled.entries()) {
      const source = captured[index];
      if (!source || row.at < from || row.at >= to) {
        continue;
      }
      const stored = sessionsIn(source);
      for (const [i, next] of sessionsIn(row).entries()) {
        const last = open.get(next.bucket);
        // The first reading has none before it that could take a booking back.
        const left = (last && stored[i]?.left) ?? next.left;
        const { used, ...counted } = confirmedOf(last, next);
        if (seats.has(next.account)) {
          own += usedBySeat(last, next, left);
          read = true;
        } else {
          others += used;
        }
        open.set(next.bucket, { ...next, ...counted, stored: left });
      }
    }
    // A week without any use tells nothing.
    return read && own + others > 0 ? [own / others] : [];
  });
  return shares.length > 0 ? Math.max(...shares) : Infinity;
};
