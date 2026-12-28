import {
  balanceKey,
  compactCapture,
  patternOf,
  withBalances,
  withResets,
} from "./capture-format.ts";
import { limit, noReset, session, week } from "./claude-inventory.ts";
import type { StartsWithUse } from "./claude-replay.ts";
import { closeGroup, dateOf, followBack, newTrail } from "./codex-periods.ts";
import type { DatedAnswer, Trail } from "./codex-periods.ts";
import type { Reading } from "./readings.ts";

const provider = "codex";

type Answer = Omit<DatedAnswer, "resetAt"> & {
  readonly resetAt: number | null;
};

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

/** The limits of every account that was read, whatever the others lack. An unused
 * one has no date. */
export const limitsIn = (row: Reading) => {
  const capture = compactCapture(row);
  return (capture?.pattern.entries ?? []).flatMap(({ s, offset }) =>
    s.provider === provider
      ? s.windows.flatMap(({ bucket, limit: most, periodMs }, i): Answer[] => {
          const at = offset + 2 + 4 * i;
          const [observedAt = 0, remaining = 0, , ends = noReset] =
            capture?.values.slice(at, at + 4) ?? [];
          const resetAt = ends === noReset ? null : ends;
          return periodMs === null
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

/** Those of them that have a date. */
export const datedIn = (row: Reading) =>
  limitsIn(row).filter((w): w is DatedAnswer => w.resetAt !== null);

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
  const back = history.toReversed();
  for (const row of back) {
    for (const w of datedIn(row)) {
      const trail = trails.get(w.bucket) ?? newTrail();
      trails.set(w.bucket, trail);
      followBack(trail, w);
      lengths.add(w.periodMs);
    }
  }
  for (const trail of trails.values()) {
    closeGroup(trail);
    if (trail.waits) {
      byUse.add(trail.own?.periodMs ?? 0);
    }
  }
  const rows = back.map((row) => {
    const dates = new Map<string, number | null>();
    const whole = new Set<string>();
    for (const w of datedIn(row)) {
      const trail = trails.get(w.bucket);
      const date = trail ? dateOf(trail, w) : w.resetAt;
      if (date !== w.resetAt) {
        dates.set(w.bucket, date);
      }
      // Only a booking can lower a limit that nobody has used. Its first period
      // can begin with more than that.
      if (date === null && w.remaining !== w.limit) {
        whole.add(balanceKey(provider, w.bucket));
      }
    }
    if (dates.size === 0) {
      return row;
    }
    const dated = withResets(row, provider, (bucket, resetAt) => {
      const date = dates.get(bucket);
      return date === undefined ? resetAt : date;
    });
    return whole.size === 0
      ? dated
      : withBalances(dated, ({ key, limit: most }, remaining) =>
          most !== null && whole.has(key) ? most : remaining
        );
  });
  const open = [...lengths].filter((length) => !byUse.has(length));
  return {
    clocks: clocksFor(open),
    rows: rows.toReversed(),
  };
};
