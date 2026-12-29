import { resetLead } from "pool-routing/claude-windows";

import { isFilled } from "./capture-format.ts";
import { limit as whole, week } from "./claude-inventory.ts";
import { limitsIn } from "./codex-limits.ts";
import { LONGEST_CARRIED_MS } from "./readings.ts";
import type { Reading } from "./readings.ts";

const lead = resetLead({ billing: "quota", provider: "codex" });
const wholePercent = whole / 100;
// Two captures can hold the same answer, and it can't confirm itself.
const sameAnswer = 2000;

/** What one period lost within one span. */
interface Part {
  readonly span: number;
  units: number;
}

interface Level {
  observedAt: number;
  /** An unused limit has no date. */
  resetAt: number | null;
  /** The least that two answers of this period agree on. */
  lowest: number;
  /** The answer before, which the next one still has to confirm. */
  last: number;
  part?: Part | undefined;
}

// Nobody gave the answers of a filled minute, so they confirm nothing. They only
// say that the account was not unread.
const answersIn = (row: Reading, levels: ReadonlyMap<string, Level>) => {
  if (!isFilled(row)) {
    return limitsIn(row);
  }
  for (const { bucket, observedAt } of limitsIn(row)) {
    const level = levels.get(bucket);
    if (level) {
      level.observedAt = observedAt;
    }
  }
  return [];
};

interface Span {
  readonly from: number;
  readonly to: number;
}

/** What the weekly limits of Codex lost in each of these spans, at least. It needs
 * no dates of the five hours, so it also holds for a pool whose dates don't fit
 * together. Only a new lowest balance that the next answer confirms counts, since
 * the last booking of a period never comes back. Rounding can show a period up to
 * one percent too much, so each one counts one less in each span. What an account
 * lost while nobody read it can be somebody else's use, so it counts as unknown.
 * So does what is confirmed right after a span began: it can be from before. */
export const weekAlone = (
  samples: readonly Reading[],
  spans: readonly Span[]
): readonly number[] => {
  const levels = new Map<string, Level>();
  const parts: Part[] = [];
  for (const row of samples) {
    const span = spans.findIndex(
      (s) => row.at >= s.from + LONGEST_CARRIED_MS && row.at < s.to
    );
    for (const w of answersIn(row, levels)) {
      if (
        w.periodMs !== week ||
        w.limit === null ||
        // In use without a date, so no period can take it.
        (w.resetAt === null && w.remaining !== w.limit)
      ) {
        continue;
      }
      const { bucket, limit, observedAt, remaining, resetAt } = w;
      const level = levels.get(bucket);
      const known =
        level !== undefined &&
        observedAt - level.observedAt < LONGEST_CARRIED_MS;
      if (
        !known ||
        resetAt === null ||
        level.resetAt === null ||
        Math.abs(resetAt - level.resetAt) > 2 * lead
      ) {
        // What was gone before the first reading, nothing tells.
        const lowest = known ? limit : remaining;
        levels.set(bucket, { last: remaining, lowest, observedAt, resetAt });
        continue;
      }
      if (observedAt - level.observedAt < sameAnswer) {
        level.last = remaining;
        continue;
      }
      const lowest = Math.min(level.lowest, Math.max(level.last, remaining));
      let { part } = level;
      if (lowest < level.lowest && span !== -1) {
        if (part?.span !== span) {
          part = { span, units: 0 };
          parts.push(part);
        }
        part.units += level.lowest - lowest;
      }
      levels.set(bucket, {
        last: remaining,
        lowest,
        observedAt,
        part,
        resetAt,
      });
    }
  }
  const lost = spans.map(() => 0);
  for (const { span, units } of parts) {
    lost[span] = (lost[span] ?? 0) + Math.max(0, units - wholePercent);
  }
  return lost;
};
