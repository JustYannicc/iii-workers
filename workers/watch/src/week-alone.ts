import { resetLead } from "pool-routing/claude-windows";

import { limit as whole, week } from "./claude-inventory.ts";
import { datedIn } from "./codex-limits.ts";
import type { Reading } from "./readings.ts";

const lead = resetLead({ billing: "quota", provider: "codex" });
const wholePercent = whole / 100;
// Two captures can hold the same answer, and it can't confirm itself.
const sameAnswer = 2000;

interface Level {
  observedAt: number;
  resetAt: number;
  /** The least that two answers of this period agree on. */
  lowest: number;
  /** The answer before, which the next one still has to confirm. */
  last: number;
}

interface Span {
  readonly from: number;
  readonly to: number;
}

/** What the weekly limits of Codex lost in each of these spans, at least. It needs
 * no dates of the five hours, so it also holds for a pool whose dates don't fit
 * together. Only a new lowest balance that the next answer confirms counts, since
 * the last booking of a period never comes back. Whole percents can show up to
 * half of one too much at both ends of a span, so each account counts one less. */
export const weekAlone = (
  samples: readonly Reading[],
  spans: readonly Span[]
): readonly number[] => {
  const levels = new Map<string, Level>();
  const lost = spans.map(() => new Map<string, number>());
  for (const row of samples) {
    const own = lost[spans.findIndex((s) => row.at >= s.from && row.at < s.to)];
    for (const w of datedIn(row)) {
      if (w.periodMs !== week || w.limit === null) {
        continue;
      }
      const { bucket, limit, observedAt, remaining, resetAt } = w;
      const level = levels.get(bucket);
      if (!level || Math.abs(resetAt - level.resetAt) > 2 * lead) {
        // What was gone before the first reading, nothing tells.
        const lowest = level ? limit : remaining;
        levels.set(bucket, { last: remaining, lowest, observedAt, resetAt });
        continue;
      }
      if (observedAt - level.observedAt < sameAnswer) {
        level.last = remaining;
        continue;
      }
      const lowest = Math.min(level.lowest, Math.max(level.last, remaining));
      own?.set(bucket, (own.get(bucket) ?? 0) + level.lowest - lowest);
      levels.set(bucket, { last: remaining, lowest, observedAt, resetAt });
    }
  }
  return lost.map((accounts) => {
    let sum = 0;
    for (const units of accounts.values()) {
      sum += Math.max(0, units - wholePercent);
    }
    return sum;
  });
};
