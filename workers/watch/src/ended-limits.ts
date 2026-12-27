import { RESET_LEAD_MS } from "pool-routing/claude-windows";

import { holdsBack } from "./limit-periods.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import type { Reading, RouteReading, WindowReading } from "./readings.ts";

// The proxy refuses an answer that still names the date just passed, and dates
// the account by that attempt.
const lateAnswer = 5000;

// Answers are at most 97 seconds old when they are captured, so two captures in a
// row can miss a balance. A capture can be 26 seconds late.
const longestMissing = 90_000;

/** How far back the capture can lie that still had such an account. */
export const LONGEST_BETWEEN_MS = 2 * 60_000;

/** An account whose limit ended after its last answer. */
export interface Refilled {
  /** Whether none of its other limits is empty for one of its models. */
  readonly hasBalance: boolean;
  /** Whether it has a free stream for such a model as well. */
  readonly canServe: boolean;
}

const routesOf = (row: Reading, provider: string, account: string) =>
  row.routes.filter((r) => r.provider === provider && r.account === account);

const lacksBalance = (routes: readonly RouteReading[]) =>
  routes.length > 0 && routes.every((r) => r.unavailable === true);

// A silent writer or a renewal withholds every balance. That says nothing about
// the provider's answers.
const withheld = (routes: readonly RouteReading[]) =>
  routes.some((r) => r.unavailableReason !== undefined);

// The account itself still answers, and nobody holds it back.
const answers = (r: RouteReading, now: number) =>
  r.billing === "quota" &&
  r.connected &&
  r.unavailableReason === undefined &&
  r.observedAt <= now &&
  now - r.observedAt < DEFAULT_MAX_SAMPLE_GAP_MS;

const refilled = (
  provider: string,
  account: string,
  rows: readonly Reading[],
  now: number
): Refilled | undefined => {
  const captures = rows.flatMap((row) => {
    const routes = routesOf(row, provider, account);
    return withheld(routes) ? [] : [{ at: row.at, routes }];
  });
  const known = captures.findLastIndex(({ routes }) => !lacksBalance(routes));
  const [before, first, last] = [
    captures[known],
    captures[known + 1],
    captures.at(-1),
  ];
  if (
    !before ||
    !first ||
    !last ||
    last.at !== rows.at(-1)?.at ||
    last.at - first.at >= longestMissing ||
    // The next capture can be late or fail. That buys an unread account no time.
    now - first.at >= DEFAULT_MAX_SAMPLE_GAP_MS ||
    !last.routes.every((r) => answers(r, now))
  ) {
    return;
  }
  const answered = Math.max(...last.routes.map((r) => r.observedAt));
  // The newest answer can date the end up to a minute before the stored one did.
  const ended = ({ resetAt }: WindowReading) =>
    resetAt !== null &&
    resetAt + lateAnswer > answered &&
    resetAt - RESET_LEAD_MS <= first.at;
  if (!before.routes.some((r) => r.windows.some(ended))) {
    return;
  }
  const refilledSince = (w: WindowReading) =>
    ended(w) || (w.resetAt !== null && w.resetAt <= last.at);
  const usable = before.routes.filter((r) =>
    r.windows.every(
      (w) =>
        refilledSince(w) ||
        w.remaining > 0 ||
        (!w.shared && !holdsBack(r.model, w))
    )
  );
  return {
    hasBalance: usable.length > 0,
    canServe: usable.some(({ model }) =>
      last.routes.some((r) => r.model === model && r.streams < r.maxStreams)
    ),
  };
};

/** The accounts between two periods. One of their limits ended after the last
 * answer, so the newest capture has no balance of them. How much they have now
 * is unknown until the next answer, but they are not unread. Give the readings
 * as they were stored, in their order. */
export const betweenPeriods = (
  provider: string,
  history: readonly Reading[],
  now: number
): ReadonlyMap<string, Refilled> => {
  const latest = history.at(-1);
  const accounts = new Set(
    latest?.routes.flatMap((r) =>
      r.provider === provider && r.unavailable === true ? [r.account] : []
    )
  );
  const found = new Map<string, Refilled>();
  if (!latest || latest.unavailable === true || accounts.size === 0) {
    return found;
  }
  // A failed capture says nothing about any account.
  const rows = history.filter((row) => row.unavailable !== true);
  for (const account of accounts) {
    const state = refilled(provider, account, rows, now);
    if (state) {
      found.set(account, state);
    }
  }
  return found;
};
