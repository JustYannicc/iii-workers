import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { withBalances } from "./capture-format.ts";
import type { QuotaLimit } from "./capture-format.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading } from "./readings.ts";

// What bookings took off comes back to a level seen shortly before. A limit
// that rises well above it was refilled, or read from another subscription.
const recentReadings = 5;
export const mostAbove = 0.1;

/** So many of the newest minutes only confirm the ones before them, where a rate
 * is measured. Most bookings are gone by then, even if some request ends every
 * minute. */
export const confirmingMinutes = 5;

interface Answer {
  remaining: number;
  observedAt: number;
  resetAt: number | null;
}

const startOf = ({ periodMs }: QuotaLimit, resetAt: number | null) =>
  resetAt === null || periodMs === null ? undefined : resetAt - periodMs;

// Without any date, only the next readings are known to go on.
const near = (at: number, next: number) =>
  next - at < 2 * DEFAULT_MAX_SAMPLE_GAP_MS;

/** Whether two answers give the same end of a period. A date that goes away or
 * moves by more than a provider's rounding belongs to another period. */
export const sameDate = (resetAt: number, next: number | null) =>
  next !== null && Math.abs(next - resetAt) <= RESET_LEAD_MS;

// A first date that comes late covers the readings since its period began.
const continues = (
  quota: QuotaLimit,
  at: number,
  resetAt: number | null,
  nextAt: number,
  nextReset: number | null
) =>
  resetAt === null
    ? near(at, nextAt) && (startOf(quota, nextReset) ?? 0) <= at
    : sameDate(resetAt, nextReset);

const nearlyWhole = (limit: number | null, remaining: number) =>
  limit !== null && limit - remaining <= limit * mostAbove;

type Notes = Map<Reading, Set<string>>;
const note = (notes: Notes, row: Reading, key: string) =>
  notes.set(row, (notes.get(row) ?? new Set()).add(key));

/** What only the readings before one can tell, by minute and limit. */
const lookBack = (history: readonly Reading[]) => {
  /** A rise that no booking explains. */
  const contradicted: Notes = new Map();
  /** A limit without a date that was whole in the answer before. */
  const wholeUntil: Notes = new Map();
  const recent = new Map<string, Answer & { left: number[] }>();
  for (const row of history) {
    withBalances(row, (quota, remaining, observedAt, resetAt) => {
      const { key, limit } = quota;
      const last = recent.get(key);
      const goesOn =
        last !== undefined &&
        continues(quota, last.observedAt, last.resetAt, observedAt, resetAt);
      if (
        last &&
        resetAt === null &&
        remaining !== limit &&
        (goesOn ? nearlyWhole(limit, last.remaining) : last.resetAt !== null)
      ) {
        note(wholeUntil, row, key);
      }
      if (limit === null || !goesOn) {
        // How much was left before the first reading, nothing tells.
        const left = [limit ?? 0, remaining];
        recent.set(key, { left, observedAt, remaining, resetAt });
        return remaining;
      }
      const { left } = last;
      if (
        remaining > last.remaining &&
        remaining > Math.max(...left) + limit * mostAbove
      ) {
        note(contradicted, row, key);
      }
      left.push(remaining);
      if (left.length > recentReadings) {
        left.shift();
      }
      last.observedAt = observedAt;
      last.remaining = remaining;
      last.resetAt = resetAt;
      return remaining;
    });
  }
  return { contradicted, wholeUntil };
};

interface Later extends Answer {
  /** When the period of a limit without a date turned out to start. */
  start: number | undefined;
  contradicted: boolean;
}

// Whether the period of a limit without a date starts just after this answer.
const startsAfter = (observedAt: number, start: number | undefined) =>
  start !== undefined &&
  start > observedAt &&
  start - observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

/** A stored balance is the provider's answer less what the requests booked that
 * ended after it. The next answer covers them, and what they booked too much
 * comes back. A limit only falls within its period, so what a later reading
 * leaves was left before as well. The last booking of a period stays, because
 * nothing confirms it. Only for planning: what is stored does not change.
 *
 * `lifted` has, for each provider with bookings that came back, the largest
 * share of a limit that did. */
export const settleBalances = (history: readonly Reading[]) => {
  const { contradicted, wholeUntil } = lookBack(history);
  const later = new Map<string, Later>();
  const lifted = new Map<string, number>();
  const settleRow = (row: Reading) => {
    const rises = contradicted.get(row);
    const wholeBefore = wholeUntil.get(row);
    return withBalances(row, (quota, remaining, observedAt, resetAt) => {
      const { key, limit, provider } = quota;
      const next = later.get(key);
      let start = startOf(quota, resetAt);
      let settled = remaining;
      if (next) {
        if (
          next.remaining > remaining &&
          !next.contradicted &&
          continues(quota, observedAt, resetAt, next.observedAt, next.resetAt)
        ) {
          settled = next.remaining;
        }
        if (resetAt === null && near(observedAt, next.observedAt)) {
          ({ start } = next);
          // Only a booking can have taken something off a limit that starts just
          // after the answer. Much that is gone in two answers is use from
          // before a refill nobody saw.
          if (
            limit !== null &&
            startsAfter(observedAt, start) &&
            (nearlyWhole(limit, remaining) ||
              (next.resetAt !== null && wholeBefore?.has(key) === true))
          ) {
            settled = limit;
          }
        }
      }
      if (settled > remaining && limit !== null) {
        const share = (settled - remaining) / limit;
        lifted.set(provider, Math.max(lifted.get(provider) ?? 0, share));
      }
      const entry: Later = next ?? {
        contradicted: false,
        observedAt,
        remaining,
        resetAt,
        start,
      };
      entry.contradicted = rises?.has(key) === true;
      entry.observedAt = observedAt;
      entry.remaining = settled;
      entry.resetAt = resetAt;
      entry.start = start;
      if (!next) {
        later.set(key, entry);
      }
      return settled;
    });
  };
  const rows = history.toReversed().map(settleRow).toReversed();
  return { lifted, rows };
};
