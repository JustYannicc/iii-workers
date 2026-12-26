import type { PoolCapacityHistory } from "../../../src/history-contract.ts";
import { isServing, labHealth } from "../account-state.ts";
import type { LabHealth } from "../account-state.ts";
import { labName, planName } from "../format.ts";
import {
  hasWindow,
  LIMITS_NOT_TRACKED,
  limitsRead,
  poolWindows,
} from "../limits.ts";
import type { Reading } from "../limits.ts";
import { blockedOf } from "../verdict.ts";
import { labVerdict } from "./enough-verdict.ts";
import type { LabVerdict } from "./enough-verdict.ts";
import { readerFormat } from "./moments.ts";
import type { DisplayFormat } from "./moments.ts";
import { aheadOf } from "./outlook-words.ts";
import type { PoolUsageSummaryResult, PoolView, Result } from "./pool-types.ts";
import { weeklyShortfall } from "./weekly-shortfall.ts";
import type { WeeklyShortfall } from "./weekly-shortfall.ts";

// One row per lab for "Do we have enough accounts?". Units are accounts' worth: each account's
// window counts as one. Only matching plans can give a shortfall at the current weekly pace.
// Weekly readings hold until reset. The shortfall uses the last observation
// of an empty account, which can be later than the moment it ran dry.

export interface LabWindow {
  /** Accounts' worth left: each counted account's share of its window, summed. */
  readonly left: number;
  /** Accounts the sum covers. */
  readonly of: number;
  readonly share: number;
  /** Every serving account, counted or not, so a late reading can say whose it is. */
  readonly readings: readonly Reading[];
}

export interface EnoughRow {
  readonly lab: string;
  readonly accounts: number;
  readonly plans: readonly string[];
  readonly health: LabHealth | null;
  readonly resets: string | null;
  /** Accounts in the lab that can't serve now, so none of their windows count. */
  readonly notServing: number;
  /** Serving accounts with no weekly reading since their window last reset. */
  readonly unread: number;
  /** Of those, the ones withheld on this load because a read it needed failed. */
  readonly unreadable: number;
  readonly weekly:
    | (LabWindow & { readonly resetAt: string | null; readonly resets: number })
    | null;
  readonly fiveHour: LabWindow | null;
  /** Serving accounts, so a 5-hour share over fewer of them says how many it covers. */
  readonly serving: number;
  /** A plan in the lab has a 5-hour limit, so a missing share is unread rather than absent. */
  readonly fiveHourExpected: boolean;
  readonly shortfall: WeeklyShortfall;
  readonly verdict: LabVerdict | null;
}

/** Labs with accounts in the pool, most accounts first. Each serving account counts as one. */
export const enoughRows = function enoughRows(
  view: PoolView,
  capacity: Result<PoolCapacityHistory | null> | undefined,
  summary: PoolUsageSummaryResult | undefined,
  now: number,
  failed = false,
  noHistory = false,
  display: DisplayFormat = readerFormat
): EnoughRow[] {
  const labs = [...new Set(view.accounts.map((account) => account.kind))];
  return labs
    .map((lab) => {
      const members = view.accounts.filter((account) => account.kind === lab);
      const active = members.filter(isServing);
      const weekly = poolWindows(active, "weekly", now);
      const fiveHour = poolWindows(active, "five-hour", now);
      const unread = active.length - (weekly?.of ?? 0);
      const unreadable = active.filter(
        (account) => account.limits.status === "error"
      ).length;
      const name =
        view.providers.find((entry) => entry.id === lab)?.name ?? labName(lab);
      const shortfall: WeeklyShortfall =
        weekly !== null && weekly.left > 0
          ? { reason: "quota-left" }
          : weeklyShortfall(active, now, view.accountRead);
      const verdict = labVerdict({
        shortfall,
        display,
        lab,
        name,
        weekly: weekly === null ? null : { ...weekly, unread },
        readings: {
          ...blockedOf(active, now),
          weeklyReservePercent: view.weeklyReservePercent,
          serving: active.length,
          unread,
          weekly,
        },
        capacity,
        ahead: aheadOf(view.outlooks, lab),
        summary,
        now,
        failed,
        unread,
        unreadable: Math.min(unread, unreadable),
      });
      return {
        lab,
        shortfall,
        accounts: members.length,
        plans: [
          ...new Set(
            members.flatMap((account) =>
              account.plan === undefined ? [] : [planName(account.plan)]
            )
          ),
        ],
        health: labHealth(members, now),
        resets: null,
        notServing: members.length - active.length,
        unread,
        unreadable: Math.min(unread, unreadable),
        weekly,
        fiveHour,
        serving: active.length,
        fiveHourExpected:
          members.some((account) => hasWindow(account, "five-hour")) ||
          (capacity?.ok === true &&
            capacity.value !== null &&
            capacity.value.windows.some(
              (window) =>
                window.provider === lab && window.windowSeconds === 18_000
            )),
        verdict:
          verdict?.chip === "Learning" && !noHistory
            ? { ...verdict, chip: "Unavailable" as const }
            : verdict,
      };
    })
    .toSorted((a, b) => b.accounts - a.accounts || a.lab.localeCompare(b.lab));
};

/** "1.9", "0.79" or "<0.01": rounded down like the percentage beside it, but never to nothing. */
const worthText = (left: number) => {
  if (left > 0 && left < 0.01) {
    return "<0.01";
  }
  const digits = left < 1 ? 2 : 1;
  const step = 10 ** digits;
  return (Math.floor(left * step + 1e-9) / step).toFixed(digits);
};

/** "1.9 of 3" and "accounts' weekly left"; the label says "serving" only when some aren't. */
export const weeklyText = function weeklyText(
  weekly: NonNullable<EnoughRow["weekly"]>,
  notServing: number
) {
  const left = worthText(weekly.left);
  const noun = weekly.of === 1 ? "account's" : "accounts'";
  return {
    amount: `${left} of ${weekly.of}`,
    label: `${notServing > 0 ? `serving ${noun}` : noun} weekly left`,
  };
};

/** The weekly cell of a lab with no weekly figure: why, when its accounts say. */
export const missingWeeklyText = function missingWeeklyText(row: EnoughRow) {
  if (row.notServing === row.accounts || row.unreadable > 0) {
    return uncountedText(row);
  }
  return limitsRead(row.lab) ? "No weekly reading" : LIMITS_NOT_TRACKED;
};

/** The 5-hour cell of a lab with no 5-hour figure. */
export const missingFiveHourText = (
  row: Pick<EnoughRow, "fiveHourExpected" | "lab">
) => {
  if (!limitsRead(row.lab)) {
    return "—";
  }
  return row.fiveHourExpected ? "No 5-hour reading" : "no 5-hour window";
};

/** Why some accounts don't count toward the weekly figure, or null when all do. */
export const uncountedText = function uncountedText(
  row: Pick<EnoughRow, "accounts" | "notServing" | "unread"> & {
    readonly unreadable?: number;
  }
) {
  const unreadable = row.unreadable ?? 0;
  // Unreadable accounts are among the unread: a withheld account carries no windows.
  const unread = row.unread - unreadable;
  let notServing: string | false = false;
  if (row.notServing > 0) {
    notServing = `${row.notServing} of ${row.accounts} ${row.notServing === 1 ? "isn't" : "aren't"} serving`;
    if (row.notServing === row.accounts) {
      notServing =
        row.accounts === 1
          ? "It isn't serving"
          : `None of ${row.accounts} is serving`;
    }
  }
  const parts = [
    notServing,
    unreadable > 0 && `${unreadable} couldn't be read`,
    unread > 0 &&
      `${unread} ${unread === 1 ? "has" : "have"} no weekly reading`,
  ].filter((part): part is string => typeof part === "string");
  return parts.length === 0 ? null : parts.join(" · ");
};
