import { resetLead } from "pool-routing/claude-windows";

import {
  compactCapture,
  includesProvider,
  patternOf,
  withResets,
} from "./capture-format.ts";
import { limit, noReset, session, week } from "./claude-inventory.ts";
import type { StartsWithUse } from "./claude-replay.ts";
import { LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading, WindowReading } from "./readings.ts";

const provider = "codex";
const lead = resetLead({ billing: "quota", provider });

// A month of minutes repeats a few layouts, and they already say it.
const known = new WeakMap<object, boolean>();

/** Every Codex account in this minute has its own limits, each a percentage of
 * its own ceiling. Percentages of five hours and of a week are no common
 * amount, so the plan has to count each limit by itself. */
export const countsCodexLimits = (row: Reading) => {
  const pattern = patternOf(row);
  if (!pattern) {
    return false;
  }
  const counted =
    known.get(pattern) ??
    pattern.entries.every(
      ({ s }) =>
        s.provider !== provider ||
        (s.billing === "quota" &&
          (s.windows.length === 0 ||
            s.windows.some((w) => w.periodMs === week)) &&
          s.windows.every(
            (w) =>
              w.kind === "quota" &&
              w.unit === "basis_points" &&
              w.limit === limit &&
              !w.shared &&
              w.cadence === "fixed" &&
              (w.periodMs === session || w.periodMs === week)
          ))
    );
  known.set(pattern, counted);
  return counted;
};

/** Whether the plan counts each limit of this provider by itself. */
export const countsEachLimit = (name: string, row: Reading) =>
  name === "claude" || (name === provider && countsCodexLimits(row));

// Codex dates in whole seconds, so answers this close can share a date.
const sameAnswer = 2000;

type Counter = Pick<
  WindowReading,
  "bucket" | "limit" | "observedAt" | "periodMs" | "remaining"
> & { readonly resetAt: number };

// The dated limits of every account that was read, whatever the others lack.
const datedIn = (row: Reading) => {
  const capture = compactCapture(row);
  return (capture?.pattern.entries ?? []).flatMap(({ s, offset }) =>
    s.provider === provider
      ? s.windows.flatMap(({ bucket, limit: most, periodMs }, i): Counter[] => {
          const at = offset + 2 + 4 * i;
          const [observedAt = 0, remaining = 0, , resetAt = noReset] =
            capture?.values.slice(at, at + 4) ?? [];
          return resetAt === noReset
            ? []
            : [
                {
                  bucket,
                  limit: most,
                  observedAt,
                  periodMs,
                  remaining,
                  resetAt,
                },
              ];
        })
      : []
  );
};

const fullPeriodAhead = ({ observedAt, periodMs, resetAt }: Counter) =>
  periodMs !== null && Math.abs(resetAt - observedAt - periodMs) <= lead;

/** Codex dates a limit nobody has used one whole period ahead of every answer,
 * so the date moves as fast as the answers until the first use. A whole limit
 * dated like that needs no date: if its period has begun, a later answer tells.
 * A booking can lower the balance of an unused limit. Then the next answer
 * tells, if the date was not reached: the limit was unused then too, or its
 * date is another one. Dates of one period lie at most a minute apart. */
const unused = (
  w: Counter,
  next: Counter | undefined,
  nextUnused: boolean | undefined
) =>
  fullPeriodAhead(w) &&
  (w.remaining === w.limit ||
    (next !== undefined &&
      next.observedAt + lead < w.resetAt &&
      (nextUnused === true || Math.abs(next.resetAt - w.resetAt) > lead)));

// The provider can date one period a few seconds apart in different answers.
// Give all of them the latest date. An earlier one could already be over in a
// minute that still has the balance, and the plan allows for a limit that
// refills a little before its date.
interface Period {
  readonly dates: Set<number>;
  latest: number;
}

const oneDate = (periods: readonly Period[]) => {
  const dates = new Map<number, number>();
  for (const period of periods) {
    for (const date of period.dates) {
      dates.set(date, period.latest);
    }
  }
  return dates;
};

/** What the readings tell about one limit, from the last answer back. */
interface Trail {
  /** The answer in hand, and the one after it. Whether each was unused. */
  own?: Counter;
  ownUnused?: boolean;
  next?: Counter | undefined;
  nextUnused?: boolean | undefined;
  /** The dates of an unused limit, from the last one back. */
  waited?: { readonly to: number; from: number } | undefined;
  readonly periods: Period[];
}

const datePeriod = ({ periods }: Trail, resetAt: number) => {
  const last = periods.at(-1);
  if (last && Math.abs(last.latest - resetAt) <= lead) {
    last.dates.add(resetAt);
    last.latest = Math.max(last.latest, resetAt);
  } else {
    periods.push({ dates: new Set([resetAt]), latest: resetAt });
  }
};

/** Follows one limit back in time. Says whether this answer gives no date, and
 * whether a period ended here and the next one waited for its first use. */
const follow = (trail: Trail, w: Counter) => {
  const { own } = trail;
  // Two captures can hold the same answer.
  if (own && own.observedAt - w.observedAt >= sameAnswer) {
    trail.next = own;
    trail.nextUnused = trail.ownUnused;
  }
  const { next, waited } = trail;
  trail.own = w;
  trail.ownUnused = unused(w, next, trail.nextUnused);
  if (trail.ownUnused) {
    const follows =
      next !== undefined && next.observedAt - w.observedAt < LONGEST_CARRIED_MS;
    const to = follows ? waited?.to : undefined;
    trail.waited = { from: w.resetAt, to: to ?? w.resetAt };
    return { none: true, waits: false };
  }
  datePeriod(trail, w.resetAt);
  trail.waited = undefined;
  // A new account waits as well, and so may one that comes back or was reset by
  // hand. Only a wait right after a period that ran out tells how the next
  // ones begin.
  const ranOut =
    next !== undefined &&
    next.observedAt - w.observedAt < LONGEST_CARRIED_MS &&
    next.observedAt + lead >= w.resetAt;
  return {
    none: false,
    waits: ranOut && waited !== undefined && waited.to - waited.from > 2 * lead,
  };
};

/** The clocks the work has to fit under. Where a length was seen to wait for its
 * first use, its periods start with use. For any other length the readings
 * leave it open, and both ways have to fit. */
const clocksFor = (open: readonly number[]) => {
  let fixed: readonly (readonly number[])[] = [[]];
  for (const length of open) {
    fixed = fixed.flatMap((own) => [own, [...own, length]]);
  }
  return fixed.map(
    (own): StartsWithUse =>
      (length) =>
        !own.includes(length)
  );
};

/** The readings without the dates of unused Codex limits, for the plan only, and
 * how the periods of each length begin. Five hours and a week can begin in
 * different ways, so each is decided by itself. */
export const undatedCodex = (history: readonly Reading[]) => {
  const trails = new Map<string, Trail>();
  const lengths = new Set<number>();
  const byUse = new Set<number>();
  const without: Set<string>[] = [];
  for (const row of history.toReversed()) {
    const left = new Set<string>();
    for (const w of datedIn(row)) {
      const length = w.periodMs ?? 0;
      const trail = trails.get(w.bucket) ?? { periods: [] };
      trails.set(w.bucket, trail);
      const { none, waits } = follow(trail, w);
      lengths.add(length);
      if (none) {
        left.add(w.bucket);
      }
      if (waits) {
        byUse.add(length);
      }
    }
    without.push(left);
  }
  const dates = new Map(
    [...trails].map(([bucket, { periods }]) => [bucket, oneDate(periods)])
  );
  const moved = [...trails.values()].some(({ periods }) =>
    periods.some((period) => period.dates.size > 1)
  );
  without.reverse();
  const open = [...lengths].filter((length) => !byUse.has(length));
  return {
    clocks: clocksFor(open),
    /** Some periods may follow each other at fixed times. */
    mayJoin: open.length > 0,
    rows: history.map((row, i) => {
      const left = without[i];
      return (left?.size ?? 0) > 0 || (moved && includesProvider(row, provider))
        ? withResets(row, provider, (bucket, resetAt) =>
            left?.has(bucket) === true
              ? null
              : (dates.get(bucket)?.get(resetAt) ?? resetAt)
          )
        : row;
    }),
  };
};
