import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading } from "./readings.ts";

// The proxy refuses an answer that still names the date just passed, and dates
// the account by that attempt.
const lateAnswer = 5000;

// Answers are at most 97 seconds old when they are captured, so the one after
// the end is there by the third minute.
const longestMissing = 2;

/** How far back the capture can lie that still had such an account. */
export const LONGEST_BETWEEN_MS = longestMissing * 60_000;

const routesOf = (row: Reading, provider: string, account: string) =>
  row.routes.filter((r) => r.provider === provider && r.account === account);

const lacksBalance = (routes: readonly RouteReading[]) =>
  routes.length > 0 && routes.every((r) => r.unavailable === true);

// The account itself still answers, and nobody holds it back.
const answers = (r: RouteReading, now: number) =>
  r.billing === "quota" &&
  r.connected &&
  r.unavailableReason === undefined &&
  r.observedAt <= now &&
  now - r.observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

const endedLimit = (
  provider: string,
  account: string,
  rows: readonly Reading[],
  now: number
) => {
  const own = rows.map((row) => routesOf(row, provider, account));
  const before = own.findLastIndex((routes) => !lacksBalance(routes));
  const last = own.at(-1) ?? [];
  const first = rows[before + 1];
  if (
    before === -1 ||
    !first ||
    rows.length - 1 - before > longestMissing ||
    !last.every((r) => answers(r, now))
  ) {
    return false;
  }
  const answered = Math.max(...last.map((r) => r.observedAt));
  // Two answers can date the same end up to a minute apart.
  return (own[before] ?? []).some((r) =>
    r.windows.some(
      ({ resetAt }) =>
        resetAt !== null &&
        resetAt + lateAnswer > answered &&
        resetAt - RESET_LEAD_MS <= first.at
    )
  );
};

/** The accounts between two periods. One of their limits ended after the last
 * answer, so the newest capture has no balance of them. How much they have now
 * is unknown until the next answer, but they are not unread. Give the readings
 * as they were stored, in their order. */
export const betweenPeriods = (
  provider: string,
  history: readonly Reading[],
  now: number
): ReadonlySet<string> => {
  const latest = history.at(-1);
  const accounts = new Set(
    latest?.routes.flatMap((r) =>
      r.provider === provider && r.unavailable === true ? [r.account] : []
    )
  );
  if (!latest || latest.unavailable === true || accounts.size === 0) {
    return new Set();
  }
  // A failed capture says nothing about any account.
  const rows = history
    .filter((row) => row.unavailable !== true)
    .slice(-longestMissing - 1);
  return new Set(
    [...accounts].filter((account) => endedLimit(provider, account, rows, now))
  );
};
