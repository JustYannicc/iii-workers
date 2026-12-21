// Exact readings as a gate would publish them, were any published (v1 publishes none), and the
// figures the audit reads: each a sum of the ground truth's draws, never of an answer.
import type { Figure } from "./audit.ts";
import { windowAt } from "./fixture.ts";
import {
  activeIn,
  certified,
  END,
  PROVIDERS,
  QUARTER,
  quarters,
  START,
  variable,
} from "./pool.ts";
import type { Pool } from "./pool.ts";

export { owners } from "./pool.ts";

/** The quarter the provider's window opened in at `now`, or null when none is open. */
const openedAt = (pool: Pool, name: string, now: number) => {
  const window = windowAt(pool, name, Math.floor(now / QUARTER) * QUARTER);
  return window === null ? null : Math.floor(window.start / QUARTER) * QUARTER;
};

/**
 * How an exact reading would be gated, were one published (v1 publishes none): `every-quarter`
 * only when every quarter since the reset is certified; `distinct` when the interval since the
 * previous reading has three distinct members, whatever its quarters. Both are kept as controls
 * on the audit.
 */
export type Gate = "every-quarter" | "distinct";

/** The quarter end of the latest reading `gate` would publish at `now`, or null. */
export const readingAt = (
  pool: Pool,
  name: string,
  now: number,
  gate: Gate
): number | null => {
  const start = openedAt(pool, name, now);
  if (start === null) {
    return null;
  }
  const floor = Math.floor(now / QUARTER) * QUARTER;
  let published: number | null = null;
  const since = new Set<string>();
  for (const quarter of quarters(start, floor)) {
    if (gate === "every-quarter" && !certified(pool, name, quarter)) {
      return null;
    }
    for (const member of activeIn(pool, name, quarter)) {
      since.add(member);
    }
    if (since.size >= 3) {
      published = quarter + QUARTER;
      since.clear();
    }
  }
  return published;
};

/** A published reading as the ground truth's draws it sums: every draw since the reset. */
export const readingFigure = (
  pool: Pool,
  name: string,
  now: number,
  exactAt: number
): Figure => {
  const start = openedAt(pool, name, now) ?? exactAt;
  return {
    id: `${name}@${exactAt}`,
    terms: Object.fromEntries(
      quarters(start, exactAt).flatMap((quarter) =>
        activeIn(pool, name, quarter).map((member) => [
          variable(member, name, quarter),
          1,
        ])
      )
    ),
  };
};

/** Every certified quarter's pool draw per provider, as the finest figure another function may publish. */
export const certifiedQuarterFigures = (pool: Pool): Figure[] =>
  [...PROVIDERS.keys()].flatMap((name) =>
    quarters(START, END).flatMap((quarter) =>
      certified(pool, name, quarter)
        ? [
            {
              id: `${name}#${quarter}`,
              terms: Object.fromEntries(
                activeIn(pool, name, quarter).map((member) => [
                  variable(member, name, quarter),
                  1,
                ])
              ),
            },
          ]
        : []
    )
  );
