// The words of "Where new conversations go": each account's share and why, how the lab is run, and
// when the shares were worked out. Read only from gateway::balance::explain.
import { agoText, leftText } from "./format.ts";
import type {
  BalanceAccount,
  BalanceMode,
  BalanceReason,
  BalanceVendor,
} from "./types.ts";
import { untilText } from "./when.ts";

type When = (at: string) => string;

const percent = (share: number) =>
  `${Math.round(Math.max(0, Math.min(1, share)) * 100)}%`;

/** How much of the new conversations a share is. */
export const portionText = (share: number) => {
  if (share >= 0.5) {
    return "most of the new conversations";
  }
  if (share >= 0.2) {
    return "a good part of the new conversations";
  }
  return share > 0.05
    ? "some of the new conversations"
    : "a few of the new conversations";
};

/** "20% left, resets in 1h: most of the new conversations", "used up until 13.03.2026, 23:00: none". */
export const reasonText = (
  account: BalanceAccount,
  even: boolean,
  now: number,
  when: When,
  limitsRead = true
): string => {
  const left =
    account.left === undefined ? "" : `${leftText(account.left * 100)} left`;
  const until =
    account.until === undefined ? "" : ` until ${when(account.until)}`;
  const resets =
    account.resetsAt === undefined
      ? ""
      : `, resets in ${untilText(account.resetsAt, now)}`;
  const words: Record<BalanceReason, () => string> = {
    cooling: () => `cooling down${until}: none`,
    even: () =>
      left === ""
        ? "another account has no reading yet: an even share"
        : `${left}, but another account has no reading yet: an even share`,
    "no-reading": () =>
      `${limitsRead ? "no reading yet" : "limits not tracked"}: ${even ? "an even share" : "the average share"}`,
    off: () => "turned off: none",
    pinned: () => `pinned at ${percent(account.share)}`,
    reading: () => `${left}${resets}: ${portionText(account.share)}`,
    refused: () => `refused${until}: none`,
    reserve: () => `${left}, under the reserve: none`,
    skipped: () => "skipped by a pin: none",
    unavailable: () => "unavailable at the proxy: none",
    "used-up": () => `used up${until}: none`,
  };
  return words[account.reason]();
};

export const MODE_LABELS: Readonly<Record<BalanceMode, string>> = {
  off: "Off",
  watch: "Watching",
};

const triggerWords = new Map([
  ["account-change", "after an account changed"],
  ["manual", "when asked"],
  ["settings", "after a settings change"],
  ["stale", "when a request found it out of date"],
  ["start", "when the gateway started"],
  ["turn", "after a turn"],
]);

/** "Worked out 5 min ago, after a turn", "Worked out at 13.03.2026, 08:00, when an account reset". */
export const workedOutText = (
  vendor: BalanceVendor,
  now: number,
  when: When
) => {
  const at = Date.parse(vendor.workedOutAt);
  if (vendor.trigger.includes("reset")) {
    const rest = vendor.trigger
      .filter((each) => each !== "reset")
      .map((each) => triggerWords.get(each) ?? each);
    return [
      `Worked out at ${when(vendor.workedOutAt)}, when an account reset`,
      ...rest,
    ].join(" and ");
  }
  const why = vendor.trigger.map((each) => triggerWords.get(each) ?? each);
  const ago = Number.isFinite(at) ? agoText(at, now) : "";
  return why.length === 0
    ? `Worked out ${ago}`
    : `Worked out ${ago}, ${why.join(" and ")}`;
};

/** The account list's weight, where `current` was read in this visit, before the last run's. */
export const proxyWeightText = (
  account: BalanceAccount,
  current?: { readonly weight?: number }
) =>
  `weight ${(current === undefined ? account.proxyWeight : current.weight) ?? 1}`;
