// Limit windows as the page reads them. Claude names its windows by length (7d, 5h, 7d_oi for one
// model's); Codex names them primary and secondary and says their length in minutes, so which one
// is the week is told by its minutes, never its name.
import { coolingUntil } from "./account-state.ts";
import type { Account, LimitWindow } from "./types.ts";

export type WindowKind = "weekly" | "five-hour" | "other";

const WEEK_MINUTES = 10_080;
const FIVE_HOUR_MINUTES = 300;
const CODEX_MAIN = new Set(["primary", "secondary"]);

export const windowKind = (window: LimitWindow): WindowKind => {
  if (window.name === "7d") {
    return "weekly";
  }
  if (window.name === "5h") {
    return "five-hour";
  }
  if (CODEX_MAIN.has(window.name)) {
    if (window.windowMinutes === WEEK_MINUTES) {
      return "weekly";
    }
    if (window.windowMinutes === FIVE_HOUR_MINUTES) {
      return "five-hour";
    }
  }
  return "other";
};

const lengthName = (minutes: number) => {
  if (minutes === WEEK_MINUTES) {
    return "Weekly";
  }
  if (minutes === 1440) {
    return "Daily";
  }
  return minutes % 60 === 0 ? `${minutes / 60}-hour` : `${minutes}-minute`;
};

/** "Weekly", "5-hour", "Weekly (oi)" for one model's week, else the vendor's own name. */
export const windowLabel = (window: LimitWindow): string => {
  const kind = windowKind(window);
  if (kind === "weekly") {
    return "Weekly";
  }
  if (kind === "five-hour") {
    return "5-hour";
  }
  const scoped = /^(?<length>7d|5h)_(?<scope>.+)$/u.exec(window.name)?.groups;
  if (scoped?.length !== undefined && scoped.scope !== undefined) {
    return `${scoped.length === "7d" ? "Weekly" : "5-hour"} (${scoped.scope})`;
  }
  if (CODEX_MAIN.has(window.name) && window.windowMinutes !== undefined) {
    return lengthName(window.windowMinutes);
  }
  return window.name;
};

const clamp = (share: number) => Math.max(0, Math.min(1, share));

/** The share of the window left, 0..1, or null when the vendor said nothing about it. */
export const leftShare = (window: LimitWindow): number | null => {
  if (window.leftPercent !== undefined) {
    return clamp(window.leftPercent / 100);
  }
  if (window.usedPercent !== undefined) {
    return clamp((100 - window.usedPercent) / 100);
  }
  // Refused, or at its limit, without a figure: nothing is left, which is a reading too.
  return window.limitReached === true || window.status === "rejected"
    ? 0
    : null;
};

/** Nothing left until it resets: the figure says 0, or the vendor refused without a figure. */
export const isUsedUp = (window: LimitWindow) => leftShare(window) === 0;

/** A reading holds until its window resets; after that it says nothing about the new window. */
export const isHeld = (window: LimitWindow, now: number) =>
  window.resetsAt === undefined || Date.parse(window.resetsAt) > now;

/** The account's own window of one kind whose reading still holds, if it reported one. */
export const accountWindow = (
  account: Account,
  kind: WindowKind,
  now: number
) =>
  account.limits.windows.find(
    (window) =>
      windowKind(window) === kind &&
      leftShare(window) !== null &&
      isHeld(window, now)
  );

/** When an account was last read, and whether it is cooling down now. */
export interface Reading {
  readonly at: number;
  readonly cooling: boolean;
}

export interface PooledWindow {
  /** Accounts' worth left: each counted account's share of its window, summed. */
  readonly left: number;
  /** Accounts the sum covers. */
  readonly of: number;
  readonly share: number;
  /** Counted accounts with nothing left in this window. */
  readonly usedUp: number;
  /** The soonest reset among the counted accounts. */
  readonly resetAt: string | null;
  /** How many counted accounts said when theirs resets. */
  readonly resets: number;
  /** When each counted account was read, so a late reading can say its age. */
  readonly readings: readonly Reading[];
}

/** One kind of window over a lab's accounts, each account counting as one; null when none reads. */
export const poolWindows = (
  accounts: readonly Account[],
  kind: WindowKind,
  now: number
): PooledWindow | null => {
  let left = 0;
  let of = 0;
  let usedUp = 0;
  const readings: Reading[] = [];
  const resets: string[] = [];
  for (const account of accounts) {
    const window = accountWindow(account, kind, now);
    if (window === undefined) {
      continue;
    }
    left += leftShare(window) ?? 0;
    of += 1;
    usedUp += isUsedUp(window) ? 1 : 0;
    const observed = Date.parse(account.limits.observedAt ?? "");
    if (Number.isFinite(observed)) {
      readings.push({
        at: observed,
        cooling: coolingUntil(account, now) !== null,
      });
    }
    if (
      window.resetsAt !== undefined &&
      Number.isFinite(Date.parse(window.resetsAt))
    ) {
      resets.push(window.resetsAt);
    }
  }
  if (of === 0) {
    return null;
  }
  const sorted = resets.toSorted((a, b) => Date.parse(a) - Date.parse(b));
  return {
    left,
    of,
    readings,
    resetAt: sorted[0] ?? null,
    resets: resets.length,
    share: left / of,
    usedUp,
  };
};

/** The meter's colour: a lot left, some left, little left. */
export const meterLevel = (share: number): "ok" | "warn" | "alert" => {
  if (share >= 0.7) {
    return "ok";
  }
  return share >= 0.3 ? "warn" : "alert";
};

// The labs whose limit headers the gateway reads (src/limits.ts): the others never have figures.
const LABS_WITH_LIMITS = new Set(["claude", "codex"]);

export const limitsRead = (lab: string) => LABS_WITH_LIMITS.has(lab);

/** What a lab without them shows in place of a figure: no reading is on its way. */
export const LIMITS_NOT_TRACKED = "Limits not tracked";
export const labNotTracked = "Limits aren't tracked for this lab.";

/** The account reports a window of this kind at all, whether or not its reading holds. */
export const hasWindow = (account: Account, kind: WindowKind) =>
  account.limits.windows.some((window) => windowKind(window) === kind);

// A reading is the vendor's last answer; an idle account's can be days old. Its age shows from
// an hour on.
export const READING_OLD_MS = 3_600_000;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "45m", "3h 10m", "2d 4h". */
export const durationText = (ms: number) => {
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
};

/** "just now", "12m ago", "1d 2h ago". */
export const sinceText = (at: number, now: number) =>
  now - at < MINUTE ? "just now" : `${durationText(now - at)} ago`;

/** "read 3h ago" once a reading is an hour old; nothing while it is fresh. */
export const readAgeText = (at: number | null, now: number) =>
  at !== null && now - at >= READING_OLD_MS
    ? `read ${sinceText(at, now)}`
    : null;
