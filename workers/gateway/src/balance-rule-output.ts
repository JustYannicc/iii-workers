import { Effect } from "effect";
import { call } from "iii-effect";

import type { toAccount } from "./accounts.ts";
import { BalanceFailed, balanceShares } from "./balance-contract.ts";
import type {
  AccountShare,
  RuleAccountFacts,
  SharesOfVendor,
} from "./balance-contract.ts";
import { assess, canServe } from "./balance-rule.ts";
import type { Assessed } from "./balance-rule.ts";
import { SHARES_ID } from "./balance-settings.ts";
import type { BalanceValues } from "./balance-settings.ts";

export const ruleAccount = (
  account: ReturnType<typeof toAccount>
): RuleAccountFacts => {
  const facts = {
    available: account.available,
    cooldowns: account.cooldowns.map(({ retryAt, scope }) => ({
      retryAt,
      scope,
    })),
    enabled: account.enabled,
    index: account.index,
    kind: account.kind,
    label: account.label,
    limits: account.limits,
  };
  return account.plan === undefined ? facts : { ...facts, plan: account.plan };
};

const ruleErrorCodes = new Set([
  "TIMEOUT",
  "FORBIDDEN",
  "answer_unwritten",
  "function_not_found",
  "interrupted",
  "invalid_input",
  "invalid_output",
  "invocation_failed",
  "undecodable_failure",
]);

/** Ask the configured rule without forwarding its error text. */
export const askRule = (
  balance: BalanceValues,
  instance: string,
  accounts: readonly RuleAccountFacts[],
  at: string
) => {
  const rule =
    balance.rule === SHARES_ID
      ? balanceShares
      : { ...balanceShares, id: balance.rule };
  return call(rule, {
    accounts,
    now: at,
    settings: {
      minTimeSeconds: balance.minTimeSeconds,
      pins: balance.pins,
      planSize: balance.planSize,
      reservePercent: balance.reservePercent,
      unknown: balance.unknown,
      window: balance.window,
    },
  }).pipe(
    Effect.map(({ vendors }) => vendors),
    Effect.mapError(({ code: upstream }) => {
      const code = ruleErrorCodes.has(upstream) ? upstream : "rule_failed";
      return new BalanceFailed({ instance, reason: code, step: "ask rule" });
    })
  );
};

const invalidAccountShare = (
  { share, reason, weight }: AccountShare,
  assessed: Assessed,
  eligible: boolean
): string | null => {
  if (!Number.isInteger(weight) || weight < 0 || weight > 100) {
    return "The balancing rule must return integer weights from 0 to 100.";
  }
  if (share < 0 || share > 1 || (!eligible && share !== 0)) {
    return "The balancing rule must return shares from 0 to 1 and zero for accounts that cannot serve.";
  }
  if (
    weight === 0 &&
    ((reason !== "skipped" && reason !== "reserve") ||
      assessed.reason !== reason)
  ) {
    return "The balancing rule returned a weight below the account's minimum.";
  }
  return null;
};

/** Accept a rule result only if each target belongs to the vendor in the rule's input. */
export const invalidShares = (
  accounts: readonly RuleAccountFacts[],
  vendors: readonly SharesOfVendor[],
  allowedKinds: ReadonlySet<string>,
  settings: BalanceValues,
  now: number
): string | null => {
  const byIndex = Map.groupBy(accounts, ({ index }) => index);
  const seenKinds = new Set<string>();
  const seenIndexes = new Set<string>();
  for (const { accounts: shares, kind } of vendors) {
    if (!allowedKinds.has(kind) || seenKinds.has(kind)) {
      return "The balancing rule returned an unknown or repeated vendor.";
    }
    seenKinds.add(kind);
    let hasUsable = false;
    let total = 0;
    let wrongUsable = false;
    for (const proposal of shares) {
      const { index, share, usable } = proposal;
      const matches = byIndex.get(index);
      if (
        matches?.length !== 1 ||
        matches[0]?.kind !== kind ||
        seenIndexes.has(index)
      ) {
        return "The balancing rule returned an account outside its vendor or repeated an account.";
      }
      const assessed = assess(matches[0], now, settings);
      const eligible = canServe(assessed);
      const invalid = invalidAccountShare(proposal, assessed, eligible);
      if (invalid !== null) {
        return invalid;
      }
      hasUsable ||= eligible;
      total += share;
      wrongUsable ||= usable !== eligible;
      seenIndexes.add(index);
    }
    if (hasUsable && Math.abs(total - 1) > 1e-6) {
      return "The balancing rule's shares must add up to 1 for a vendor with usable accounts.";
    }
    if (wrongUsable) {
      return "The balancing rule must report which accounts can serve.";
    }
  }
  return missingAccounts(accounts, allowedKinds, seenIndexes)
    ? "The balancing rule must return a share for every account in every watched vendor."
    : null;
};

const missingAccounts = (
  accounts: readonly RuleAccountFacts[],
  allowedKinds: ReadonlySet<string>,
  seenIndexes: ReadonlySet<string>
) =>
  accounts.some(
    ({ kind, index }) => allowedKinds.has(kind) && !seenIndexes.has(index)
  );
