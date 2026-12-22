import { windowKind } from "../limits.ts";
import type { Account } from "../types.ts";
import type { PoolView } from "./pool-types.ts";

const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;

export type WeeklyShortfall =
  | { readonly count: number; readonly until: number }
  | {
      readonly reason:
        | "refreshing"
        | "failed"
        | "incomplete"
        | "quota-left"
        | "too-early"
        | "unknown-plan"
        | "mixed-plans"
        | "uncertain-allowances";
    };

const weeklyWindow = (account: Account) => {
  const windows = account.limits.windows.filter(
    (window) => windowKind(window) === "weekly"
  );
  const [window] = windows;
  if (windows.length !== 1 || !window) {
    return;
  }
  if (
    account.kind === "claude" &&
    window.name === "7d" &&
    (window.windowMinutes ?? 10_080) === 10_080
  ) {
    return window;
  }
  return account.kind === "codex" &&
    window.windowMinutes === 10_080 &&
    (window.name === "primary" || window.name === "secondary")
    ? window
    : undefined;
};

const spentWeek = (account: Account, now: number) => {
  const window = weeklyWindow(account);
  if (
    window?.usedPercent === undefined ||
    !Number.isFinite(window.usedPercent) ||
    window.usedPercent < 100 ||
    window.limitReached === false ||
    (window.leftPercent ?? 0) !== 0 ||
    account.limits.status === "error"
  ) {
    return;
  }
  const observed = Date.parse(account.limits.observedAt ?? "");
  const reset = Date.parse(window.resetsAt ?? "");
  return observed <= now && now < reset && reset <= observed + week
    ? { observed, reset }
    : undefined;
};

// Use the same subscription identity as the personal limits display.
// An account index alone can't establish that two allowances are distinct.
const distinctAllowances = (active: readonly Account[]) => {
  const identities = active.map((a) => a.email?.trim().toLowerCase());
  return (
    new Set(active.map((a) => a.index)).size === active.length &&
    identities.every(Boolean) &&
    new Set(identities).size === active.length
  );
};

/** Only the first weekly refill matters. Every current allowance was
 * spent since the start of that account's week, even with staggered resets. */
export const weeklyShortfall = (
  active: readonly Account[],
  now: number,
  accountRead: PoolView["accountRead"]
): WeeklyShortfall => {
  if (accountRead === "refreshing" || accountRead === "failed") {
    return { reason: accountRead };
  }
  if (active.length === 0) {
    return { reason: "incomplete" };
  }
  let until = Infinity;
  let lastEmpty = -Infinity;
  for (const account of active) {
    const reading = spentWeek(account, now);
    if (reading === undefined) {
      return { reason: "incomplete" };
    }
    until = Math.min(until, reading.reset);
    lastEmpty = Math.max(lastEmpty, reading.observed);
  }
  const start = until - week;
  if (now - start < 2 * day) {
    return { reason: "too-early" };
  }
  const plans = new Set(active.map((a) => a.plan?.trim().toLowerCase()));
  if (plans.has(undefined) || plans.has("") || plans.has("unknown")) {
    return { reason: "unknown-plan" };
  }
  if (plans.size !== 1) {
    return { reason: "mixed-plans" };
  }
  if (active.length > 1 && !distinctAllowances(active)) {
    return { reason: "uncertain-allowances" };
  }
  // Stop the clock at the last empty reading. A later refusal with quota
  // headers can move it forward again, understating the pace. Round each
  // duration towards a smaller estimate so stray seconds don't add an account.
  const elapsed = Math.ceil(Math.max(2 * day, lastEmpty - start) / minute);
  const remaining = Math.max(1, Math.floor((until - now) / minute));
  return { count: Math.ceil((active.length * remaining) / elapsed), until };
};
