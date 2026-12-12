// One row per lab for "Do we have enough accounts?". Units are accounts' worth: each account's
// window counts as one, so plan multiples never surface. Only accounts that are turned on and
// signed in count; the row says how many do not.
import { coolingUntil, isServing, labHealth } from "./account-state.ts";
import type { LabHealth } from "./account-state.ts";
import { labName, planName } from "./format.ts";
import { accountWindow, hasWindow, limitsRead, poolWindows } from "./limits.ts";
import type { PooledWindow } from "./limits.ts";
import type { Account } from "./types.ts";
import { blockedOf, labVerdict, noForecast } from "./verdict.ts";
import type { ForecastVerdict, LabVerdict } from "./verdict.ts";

export interface EnoughRow {
  /** The vendor's kind: claude, codex, xai, … */
  readonly lab: string;
  readonly name: string;
  readonly accounts: number;
  readonly plans: readonly string[];
  readonly health: LabHealth;
  readonly weekly: PooledWindow | null;
  readonly fiveHour: PooledWindow | null;
  /** Accounts turned off or signed out, so none of their windows count. */
  readonly notServing: number;
  /** Serving accounts with no weekly reading that still holds. */
  readonly unread: number;
  /** Turned on and signed in. */
  readonly serving: number;
  /** The gateway reads this lab's limits at all (only Claude's and Codex's today). */
  readonly limitsRead: boolean;
  /** Some serving account has a 5-hour window, so a missing figure is unread, not absent. */
  readonly fiveHourExpected: boolean;
  readonly verdict: LabVerdict;
}

// Claude and Codex first; other labs follow by name.
const LAB_ORDER = ["claude", "codex", "xai"];

const rank = (lab: string) => {
  const at = LAB_ORDER.indexOf(lab);
  return at === -1 ? LAB_ORDER.length : at;
};

/** Two labs in the page's order. */
export const byLab = (a: string, b: string) =>
  rank(a) - rank(b) || a.localeCompare(b);

/** The labs that have accounts, in the page's order. */
export const labsOf = (accounts: readonly Account[]) =>
  [...new Set(accounts.map((account) => account.kind))].toSorted(byLab);

export const enoughRows = (
  accounts: readonly Account[],
  now: number,
  when: (at: string) => string,
  forecast: ForecastVerdict = noForecast
): EnoughRow[] =>
  labsOf(accounts).map((lab) => {
    const members = accounts.filter((account) => account.kind === lab);
    const serving = members.filter(isServing);
    const weekly = poolWindows(serving, "weekly", now);
    const unread = serving.filter(
      (account) => accountWindow(account, "weekly", now) === undefined
    ).length;
    const available = members.filter(
      (account) => account.available && isServing(account)
    ).length;
    const backAt =
      serving
        .map((account) => coolingUntil(account, now))
        .filter((at): at is string => at !== null)
        .toSorted((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;
    return {
      accounts: members.length,
      fiveHour: poolWindows(serving, "five-hour", now),
      health: labHealth(members, now),
      lab,
      name: labName(lab),
      fiveHourExpected: serving.some((account) =>
        hasWindow(account, "five-hour")
      ),
      limitsRead: limitsRead(lab),
      notServing: members.length - serving.length,
      plans: [
        ...new Set(
          members.flatMap((account) =>
            account.plan === undefined ? [] : [planName(account.plan)]
          )
        ),
      ],
      serving: serving.length,
      unread,
      verdict:
        forecast(lab) ??
        labVerdict(
          {
            ...blockedOf(serving, now),
            accounts: members.length,
            available,
            backAt,
            limitsRead: limitsRead(lab),
            name: labName(lab),
            off: members.filter((account) => !account.enabled).length,
            serving: serving.length,
            unread,
            weekly,
          },
          when
        ),
      weekly,
    };
  });

const worth = (left: number) =>
  left.toFixed(left < 1 ? 2 : 1).replace(/\.0$/u, "");

/** "1.5 of 3" and "accounts' weekly left"; the label says "serving" only when some are not. */
export const weeklyText = (
  row: Pick<EnoughRow, "notServing">,
  weekly: PooledWindow
) => {
  const noun = weekly.of === 1 ? "account's" : "accounts'";
  return {
    amount: `${worth(weekly.left)} of ${weekly.of}`,
    label: `${row.notServing > 0 ? `serving ${noun}` : noun} weekly left`,
  };
};

/** "resets Mon 09:00", or "first reset Mon 09:00" when the accounts reset at different times. */
export const resetText = (
  weekly: PooledWindow,
  when: (at: string) => string
): string | null => {
  if (weekly.resetAt === null) {
    return null;
  }
  return `${weekly.resets > 1 ? "first reset" : "resets"} ${when(weekly.resetAt)}`;
};

const notServingText = (accounts: number, notServing: number) => {
  if (notServing < accounts) {
    return `${notServing} of ${accounts} ${notServing === 1 ? "isn't" : "aren't"} serving`;
  }
  return accounts === 1 ? "It isn't serving" : `None of ${accounts} is serving`;
};

/** Why some accounts do not count, or null when all do. */
export const uncountedText = (
  row: Pick<EnoughRow, "accounts" | "notServing" | "unread">
): string | null => {
  const parts = [
    row.notServing > 0 && notServingText(row.accounts, row.notServing),
    row.unread > 0 &&
      `${row.unread} ${row.unread === 1 ? "has" : "have"} no weekly reading`,
  ].filter((part): part is string => typeof part === "string");
  return parts.length === 0 ? null : parts.join(" · ");
};

/** " · 1 of 2 accounts" when the 5-hour figure covers only some of the serving accounts. */
export const fiveHourCoverage = (
  row: Pick<EnoughRow, "serving">,
  window: PooledWindow
) =>
  window.of < row.serving ? ` · ${window.of} of ${row.serving} accounts` : "";

/** The 5-hour cell without a figure: not read here, not reported, or no such window. */
export const missingFiveHourText = (
  row: Pick<EnoughRow, "fiveHourExpected" | "limitsRead">
) => {
  if (!row.limitsRead) {
    return "—";
  }
  return row.fiveHourExpected ? "No 5-hour reading" : "no 5-hour window";
};

/** The weekly cell without a figure. */
export const missingWeeklyText = (
  row: Pick<
    EnoughRow,
    "accounts" | "limitsRead" | "name" | "notServing" | "unread"
  >
) => {
  if (!row.limitsRead) {
    return `${row.name}'s limits aren't read here`;
  }
  return uncountedText(row) ?? "No weekly reading";
};
