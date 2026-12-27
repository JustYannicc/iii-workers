import { resetLead } from "pool-routing/claude-windows";

import { week } from "./claude-inventory.ts";
import { datedIn } from "./codex-limits.ts";
import type { Reading } from "./readings.ts";

const lead = resetLead({ billing: "quota", provider: "codex" });

interface Level {
  resetAt: number;
  /** The least that was left in this period. */
  lowest: number;
}

/** What the weekly limits of Codex lost in each of these spans, at least. For a
 * pool whose dates don't fit together, so no period can be followed and nothing
 * else be counted. Within a period only a new lowest balance counts, so neither
 * a booking that comes back nor a date that jumps adds anything. */
export const weekAlone = (
  samples: readonly Reading[],
  spans: readonly { readonly from: number; readonly to: number }[]
): readonly number[] => {
  const levels = new Map<string, Level>();
  const lost = spans.map(() => 0);
  for (const row of samples) {
    const index = spans.findIndex(
      ({ from, to }) => row.at >= from && row.at < to
    );
    for (const { bucket, limit, periodMs, remaining, resetAt } of datedIn(
      row
    )) {
      if (periodMs !== week || limit === null) {
        continue;
      }
      const level = levels.get(bucket);
      const renewed =
        level !== undefined && Math.abs(resetAt - level.resetAt) > 2 * lead;
      // What was gone before the first reading, nothing tells.
      const before = renewed ? limit : (level?.lowest ?? remaining);
      const lowest = Math.min(before, remaining);
      lost[index] = (lost[index] ?? 0) + before - lowest;
      levels.set(bucket, { lowest, resetAt });
    }
  }
  return spans.map((_span, i) => lost[i] ?? 0);
};
