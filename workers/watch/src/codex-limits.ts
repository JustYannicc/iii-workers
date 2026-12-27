import { resetLead } from "pool-routing/claude-windows";

import { compactWindows, patternOf, withResets } from "./capture-format.ts";
import { limit, session, week } from "./claude-inventory.ts";
import type { Reading } from "./readings.ts";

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

type Counter = NonNullable<ReturnType<typeof compactWindows>>[number];

const fullPeriodAhead = ({ observedAt, periodMs, resetAt }: Counter) =>
  resetAt !== null &&
  periodMs !== null &&
  Math.abs(resetAt - observedAt - periodMs) <= lead;

/** Codex dates a limit nobody has used one whole period ahead of every answer,
 * so the date moves with the answers until the first use. The next answer
 * tells: a date it no longer gives, though it was not reached, was none. After
 * the last answer only a whole balance can tell. */
const unused = (w: Counter, next: Counter | undefined) => {
  if (!fullPeriodAhead(w) || w.resetAt === null) {
    return false;
  }
  return next === undefined || next.observedAt + lead >= w.resetAt
    ? w.remaining === w.limit
    : (next.resetAt ?? Infinity) > w.resetAt;
};

/** The readings without the dates of unused Codex limits, for the plan only,
 * and whether any limit was seen to wait for its first use. */
export const undatedCodex = (history: readonly Reading[]) => {
  const next = new Map<string, Counter>();
  const latest = new Map<string, number>();
  const rows: Reading[] = [];
  let startsWithUse = false;
  for (const row of history.toReversed()) {
    const left = new Set<string>();
    for (const w of compactWindows(row, provider) ?? []) {
      if (w.resetAt !== null && unused(w, next.get(w.bucket))) {
        left.add(w.bucket);
        const last = latest.get(w.bucket) ?? w.resetAt;
        latest.set(w.bucket, last);
        // A period that joins the last one keeps its date from the start.
        startsWithUse ||= last - w.resetAt > 2 * lead;
      } else {
        latest.delete(w.bucket);
      }
      next.set(w.bucket, w);
    }
    rows.push(
      left.size === 0
        ? row
        : withResets(row, provider, (bucket, resetAt) =>
            left.has(bucket) ? null : resetAt
          )
    );
  }
  return { rows: rows.toReversed(), startsWithUse };
};
