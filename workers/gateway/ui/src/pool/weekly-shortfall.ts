import { windowKind } from "../limits.ts";
import type { Account } from "../types.ts";

const minute = 60_000;
const day = 1440 * minute;
const week = 7 * day;

export type WeeklyShortfall =
  | { readonly count: number; readonly until: number }
  | {
      readonly reason:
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
  if (
    account.kind === "codex" &&
    window.windowMinutes === 10_080 &&
    (window.name === "primary" || window.name === "secondary")
  ) {
    return window;
  }
};

const spentUntil = (account: Account, now: number) => {
  const window = weeklyWindow(account);
  if (
    window?.usedPercent !== 100 ||
    window.limitReached === false ||
    (window.leftPercent ?? 0) !== 0 ||
    account.limits.status === "error"
  ) {
    return;
  }
  const observed = Date.parse(account.limits.observedAt ?? "");
  const reset = Date.parse(window.resetsAt ?? "");
  if (observed <= now && now < reset && reset <= observed + week) {
    return reset;
  }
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
  current: boolean
): WeeklyShortfall => {
  if (!current || active.length === 0) {
    return { reason: "incomplete" };
  }
  let until = Infinity;
  for (const account of active) {
    const reset = spentUntil(account, now);
    if (reset === undefined) {
      return { reason: "incomplete" };
    }
    until = Math.min(until, reset);
  }
  const remaining = until - now;
  if (week - remaining < 2 * day) {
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
  // Use the minute shown on the page. A few seconds over a whole
  // account shouldn't add another one. Keep the last minute positive.
  const time = Math.max(1, Math.floor(remaining / minute));
  return {
    count: Math.ceil((active.length * time) / (week / minute - time)),
    until,
  };
};
