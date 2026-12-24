// The balancing rule, pure: per vendor, each account's share of new conversations is what is left
// of its longest window divided by the time until that window resets, normalised over the vendor's
// accounts. An account that is used up, refused, cooling down, off or unavailable gets none until
// it comes back. A reading is valid when it has a time and its window has not reset since.
import type { Mutable } from "effect/Types";

import type {
  ShareReason,
  RuleAccountFacts,
  AccountShare,
  SharesOfVendor,
} from "./balance-contract.ts";
import type { RuleParameters } from "./balance-settings.ts";
import { whyOf } from "./balance-words.ts";

type Window = RuleAccountFacts["limits"]["windows"][number];

const unitMinutes = new Map([
  ["d", 1440],
  ["h", 60],
  ["m", 1],
]);

/** A window's length: the vendor's minutes, else read from a name such as 7d or 5h. */
export const minutesOf = (window: Window): number | undefined => {
  if (window.windowMinutes !== undefined) {
    return window.windowMinutes > 0 ? window.windowMinutes : undefined;
  }
  const match = /^(?<count>\d+)(?<unit>[dhm])$/u.exec(window.name)?.groups;
  const unit = unitMinutes.get(match?.unit ?? "");
  return unit === undefined ? undefined : Number(match?.count) * unit;
};

/** Codex names the limits of single models like these two and gives them the same length. */
const CODEX_OWN = new Set(["primary", "secondary"]);

/** The limits of the account as a whole. One model's week says nothing of what the account has left. */
export const ownWindows = ({ kind, limits }: RuleAccountFacts) =>
  kind === "codex"
    ? limits.windows.filter(({ name }) => CODEX_OWN.has(name))
    : limits.windows;

/** The window the rule reads: the longest (or shortest) of the account's own, never a model's. */
export const ruleWindow = (
  account: RuleAccountFacts,
  which: RuleParameters["window"]
): Window | undefined => {
  const sized = ownWindows(account).flatMap((window) => {
    const minutes = minutesOf(window);
    return minutes === undefined ? [] : [{ minutes, window }];
  });
  const sorted = sized.toSorted((a, b) =>
    which === "long" ? b.minutes - a.minutes : a.minutes - b.minutes
  );
  return sorted[0]?.window;
};

const leftOf = (window: Window): number | undefined => {
  if (window.leftPercent !== undefined) {
    return Math.max(0, Math.min(1, window.leftPercent / 100));
  }
  return window.usedPercent === undefined
    ? undefined
    : Math.max(0, Math.min(1, 1 - window.usedPercent / 100));
};

/** 20 for a Max 20x plan, else 1. */
export const planSize = (plan: string | undefined) => {
  const size = Number(/(?<size>\d+)x\b/iu.exec(plan ?? "")?.groups?.size);
  return Number.isFinite(size) && size > 0 ? size : 1;
};

const ahead = (at: string | undefined, now: number) =>
  at !== undefined && Date.parse(at) > now;

export interface Assessed {
  readonly account: RuleAccountFacts;
  readonly reason: ShareReason;
  readonly left?: number;
  readonly resetsAt?: string;
  readonly until?: string;
  /** left ÷ time for a valid reading; the pinned share for a pin. */
  readonly value?: number;
}

const latest = (instants: readonly string[]) =>
  instants.toSorted((a, b) => Date.parse(b) - Date.parse(a))[0];

/** Why the proxy itself keeps the account out: turned off, cooling down, unavailable. */
const heldBack = (
  account: RuleAccountFacts,
  now: number
): Assessed | undefined => {
  if (!account.enabled) {
    return { account, reason: "off" };
  }
  const cooling = latest(
    account.cooldowns
      .filter(
        ({ retryAt, scope }) => scope === "credential" && ahead(retryAt, now)
      )
      .map(({ retryAt }) => retryAt)
  );
  if (cooling !== undefined) {
    return { account, reason: "cooling", until: cooling };
  }
  return account.available ? undefined : { account, reason: "unavailable" };
};

/** The reading the rule takes, when it is valid: it has a time and its window has not reset. */
const readingOf = (
  account: RuleAccountFacts,
  now: number,
  which: RuleParameters["window"]
) => {
  const window = ruleWindow(account, which);
  const left = window === undefined ? undefined : leftOf(window);
  const resetsAt = window?.resetsAt;
  return account.limits.observedAt !== undefined &&
    left !== undefined &&
    resetsAt !== undefined &&
    ahead(resetsAt, now)
    ? { left, resetsAt }
    : undefined;
};

/** When any of the account's own windows is refused and not reset yet (a 5h one only does this). */
const refusedUntil = (account: RuleAccountFacts, now: number) =>
  account.limits.observedAt === undefined
    ? undefined
    : latest(
        ownWindows(account).flatMap((each) =>
          minutesOf(each) !== undefined &&
          each.status === "rejected" &&
          each.resetsAt !== undefined &&
          ahead(each.resetsAt, now)
            ? [each.resetsAt]
            : []
        )
      );

/** One account on its own: why it has no share, or what its reading says. */
export const assess = (
  account: RuleAccountFacts,
  now: number,
  settings: RuleParameters
): Assessed => {
  const pin = settings.pins[account.index];
  const held = heldBack(account, now);
  if (held !== undefined) {
    return held;
  }
  if (pin === "skip") {
    return { account, reason: "skipped" };
  }
  const reading = readingOf(account, now, settings.window);
  if (pin !== undefined) {
    return { account, reason: "pinned", value: pin / 100, ...reading };
  }
  const refused = refusedUntil(account, now);
  if (refused !== undefined) {
    return { account, reason: "refused", until: refused, ...reading };
  }
  if (reading === undefined) {
    return { account, reason: "no-reading" };
  }
  const { left, resetsAt } = reading;
  if (left <= 0) {
    return { account, left, reason: "used-up", resetsAt, until: resetsAt };
  }
  if (left * 100 < settings.reservePercent) {
    return { account, left, reason: "reserve", resetsAt, until: resetsAt };
  }
  const seconds = Math.max(
    settings.minTimeSeconds,
    (Date.parse(resetsAt) - now) / 1000
  );
  const size = settings.planSize ? planSize(account.plan) : 1;
  return {
    account,
    left,
    reason: "reading",
    resetsAt,
    value: (left * size) / seconds,
  };
};

/** Reasons a person chose, where weight 0 ("never") is meant. */
const NEVER = new Set<ShareReason>(["reserve", "skipped"]);

export const canServe = ({ reason, value }: Assessed) =>
  reason === "reading" ||
  reason === "no-reading" ||
  (reason === "pinned" && (value ?? 0) > 0);

/** Shares for one vendor's accounts. */
const vendorShares = (
  kind: string,
  accounts: readonly RuleAccountFacts[],
  now: number,
  settings: RuleParameters
): SharesOfVendor => {
  const assessed = accounts.map((account) => assess(account, now, settings));
  // Pins take their share first; more than 100% of pins is scaled down to 100%.
  const pinnedRaw = assessed
    .filter((one) => one.reason === "pinned")
    .reduce((sum, one) => sum + (one.value ?? 0), 0);
  const rest = assessed.filter(
    (one) => one.reason === "reading" || one.reason === "no-reading"
  );
  // If only pins can serve, they divide all of the traffic in the pinned proportions.
  const pinnedTotal =
    rest.length === 0 && pinnedRaw > 0 ? 1 : Math.min(1, pinnedRaw);
  const even =
    settings.unknown === "even" &&
    rest.some((one) => one.reason === "no-reading");
  const valid = rest.filter((one) => one.reason === "reading");
  const average =
    valid.length === 0
      ? 1
      : valid.reduce((sum, one) => sum + (one.value ?? 0), 0) / valid.length;
  const valueOf = (one: Assessed) =>
    even || one.value === undefined ? average : one.value;
  const total = rest.reduce((sum, one) => sum + valueOf(one), 0);
  const shareOf = (one: Assessed) => {
    if (one.reason === "pinned") {
      return pinnedRaw === 0 ? 0 : ((one.value ?? 0) / pinnedRaw) * pinnedTotal;
    }
    if (one.reason !== "reading" && one.reason !== "no-reading") {
      return 0;
    }
    return total > 0 ? (valueOf(one) / total) * (1 - pinnedTotal) : 0;
  };
  return {
    accounts: assessed.map((one): AccountShare => {
      const reason: ShareReason =
        even && one.reason === "reading" ? "even" : one.reason;
      const share = shareOf(one);
      const result: Mutable<AccountShare> = {
        index: one.account.index,
        label: one.account.label,
        reason,
        share,
        usable: canServe(one),
        // In the proxy a weight of 0 means never, not last, and would outlast a missed reset. Only a
        // person's choice (a skip pin, the reserve) is 0; every other account keeps 1, so one with
        // no share gets a sliver: the proxy skips it while it cools down, and a refusal moves that
        // request to another account in milliseconds.
        weight: NEVER.has(reason) ? 0 : Math.max(1, Math.round(share * 100)),
        why: whyOf({ ...one, reason }, share, now, settings),
      };
      if (one.left !== undefined) {
        result.left = one.left;
      }
      if (one.resetsAt !== undefined) {
        result.resetsAt = one.resetsAt;
      }
      if (one.until !== undefined) {
        result.until = one.until;
      }
      return result;
    }),
    even,
    kind,
  };
};

/** The rule over every vendor, vendors by name; an account competes only within its vendor. */
export const shares = (
  accounts: readonly RuleAccountFacts[],
  now: number,
  settings: RuleParameters
): readonly SharesOfVendor[] =>
  [...new Set(accounts.map((account) => account.kind))].toSorted().map((kind) =>
    vendorShares(
      kind,
      accounts.filter((account) => account.kind === kind),
      now,
      settings
    )
  );
