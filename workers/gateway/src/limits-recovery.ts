// Recovery, per model the caller's key sees: available now, exhausted until a known time, or not
// (unavailable, unknown). Pure. An account's recovery is the latest of its blocking items; a
// model's the earliest of its accounts'. No guess from missing or partial data: a model is never
// exhausted while an account that might serve it is unread.
import { eligibleFor, isoOf, msOf, unreadAccounts } from "./limits-pool.ts";
import type { PoolAccount, PoolReading } from "./limits-pool.ts";
import { isSpent } from "./limits-windows.ts";

export type RecoveryState =
  | "available"
  | "exhausted"
  | "unavailable"
  | "unknown";

export interface RecoveryEntry {
  readonly modelIds: readonly string[];
  readonly state: RecoveryState;
  readonly resetsAt: string | null;
}

/** Something that keeps an account from serving a model: a quota or not, until a time or not. */
interface Block {
  readonly quota: boolean;
  readonly until: number | undefined;
}

type AccountOutcome =
  | { readonly kind: "serves" }
  | { readonly kind: "quota"; readonly until: number }
  | { readonly kind: "untimed" }
  | { readonly kind: "blocked" }
  | { readonly kind: "mixed" };

export const QUOTA_REASONS = new Set(["credential_quota", "quota"]);

const blocksOf = (account: PoolAccount, model: string): Block[] => {
  const blocks: Block[] = [];
  let quotaCooldown = false;
  for (const cooldown of account.cooldowns) {
    const applies =
      cooldown.scope === "credential" ||
      (cooldown.scope === "model" && cooldown.model === model);
    if (applies) {
      const quota = QUOTA_REASONS.has(cooldown.reason);
      quotaCooldown ||= quota;
      blocks.push({ quota, until: msOf(cooldown.retryAt) });
    }
  }
  const windows = [
    ...account.limits.windows,
    ...(account.modelLimits[model]?.windows ?? []),
  ];
  for (const window of windows) {
    if (isSpent(window)) {
      blocks.push({ quota: true, until: msOf(window.resetsAt) });
    }
  }
  // Down for the proxy with no quota cooldown to say why: an error, a refresh failure.
  if (!account.available && !quotaCooldown) {
    blocks.push({ quota: false, until: undefined });
  }
  return blocks;
};

const outcomeOf = (
  account: PoolAccount,
  model: string,
  now: number
): AccountOutcome => {
  const blocks = blocksOf(account, model);
  if (blocks.length === 0) {
    return { kind: "serves" };
  }
  const quota = blocks.filter((block) => block.quota);
  if (quota.length === 0) {
    return { kind: "blocked" };
  }
  if (quota.length < blocks.length) {
    return { kind: "mixed" };
  }
  let latest = 0;
  for (const { until } of quota) {
    if (until === undefined || until <= now) {
      return { kind: "untimed" };
    }
    latest = Math.max(latest, until);
  }
  return { kind: "quota", until: latest };
};

interface ModelRecovery {
  readonly model: string;
  readonly state: RecoveryState;
  readonly resetsAt: number | undefined;
  /** The accounts it rests on, eligible and unread, as one key. */
  readonly accounts: string;
}

/** A model's state, and when it recovers when it is exhausted. */
interface ModelState {
  readonly state: RecoveryState;
  readonly resetsAt?: number;
}

const stateOf = (
  outcomes: readonly AccountOutcome[],
  unread: number
): ModelState => {
  if (outcomes.some((outcome) => outcome.kind === "serves")) {
    return { state: "available" };
  }
  if (unread > 0) {
    return { state: "unknown" };
  }
  if (outcomes.every((outcome) => outcome.kind === "blocked")) {
    return { state: "unavailable" };
  }
  let earliest = Number.POSITIVE_INFINITY;
  for (const outcome of outcomes) {
    if (outcome.kind !== "quota") {
      return { state: "unknown" };
    }
    earliest = Math.min(earliest, outcome.until);
  }
  return { resetsAt: earliest, state: "exhausted" };
};

const recoveryOf = (
  reading: PoolReading,
  model: string,
  now: number
): ModelRecovery => {
  const eligible = eligibleFor(reading, model);
  const unread = unreadAccounts(reading);
  const { state, resetsAt } = stateOf(
    eligible.map((account) => outcomeOf(account, model, now)),
    unread.length
  );
  return {
    accounts: JSON.stringify([
      eligible.map((account) => account.index).toSorted(),
      unread.map((account) => account.index).toSorted(),
    ]),
    model,
    resetsAt,
    state,
  };
};

/**
 * Recovery for each model, in the key's order, grouped only where state, reset and the accounts
 * behind them are the same. Each model appears once.
 */
export const recoveryFor = (
  reading: PoolReading,
  visible: readonly string[],
  now: number
): RecoveryEntry[] => {
  const groups = new Map<string, { entry: RecoveryEntry; ids: string[] }>();
  for (const model of new Set(visible)) {
    const recovery = recoveryOf(reading, model, now);
    const resetsAt =
      recovery.resetsAt === undefined ? null : isoOf(recovery.resetsAt);
    const key = JSON.stringify([recovery.state, resetsAt, recovery.accounts]);
    const group = groups.get(key) ?? {
      entry: { modelIds: [], resetsAt, state: recovery.state },
      ids: [],
    };
    group.ids.push(model);
    groups.set(key, group);
  }
  return [...groups.values()].map(({ entry, ids }) => ({
    ...entry,
    modelIds: ids,
  }));
};

/** At least one visible model is usable now; otherwise the next known useful recovery, if any. */
export const poolOf = (recovery: readonly RecoveryEntry[]) => {
  if (recovery.some((entry) => entry.state === "available")) {
    return { available: true, resetsAt: null };
  }
  let earliest: string | null = null;
  for (const entry of recovery) {
    if (entry.state !== "exhausted" || entry.resetsAt === null) {
      return { available: false, resetsAt: null };
    }
    if (
      earliest === null ||
      Date.parse(entry.resetsAt) < Date.parse(earliest)
    ) {
      earliest = entry.resetsAt;
    }
  }
  return { available: false, resetsAt: earliest };
};

/** Every enabled account was read with a readable model list. */
export const isComplete = (reading: PoolReading) =>
  unreadAccounts(reading).length === 0;
