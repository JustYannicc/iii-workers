// The display windows: per vendor, window and model scope, the share of the pool's allowance used,
// raw and after a spent week blocks a session. Pure, and never used for recovery. Equal weights,
// each shared allowance once: an estimate (`assumed_equal`), withheld (null) when any account it
// counts has no figure.
import { Order } from "effect";

import { present } from "./fields.ts";
import { allowanceOf, perAllowance } from "./limits-allowances.ts";
import type { Figure } from "./limits-allowances.ts";
import { eligibleFor, isoOf, msOf, unreadAccounts } from "./limits-pool.ts";
import type { PoolAccount, PoolReading } from "./limits-pool.ts";
import { blocksSession, isSpent, meaningOf } from "./limits-windows.ts";
import type { Limits, Window, WindowMeaning } from "./limits-windows.ts";

export interface DisplayWindow extends WindowMeaning {
  readonly provider: string;
  readonly modelIds?: readonly string[];
  readonly usedPercent: number | null;
  readonly effectiveUsedPercent: number | null;
  readonly weighting: "assumed_equal";
  readonly resetsAt?: string;
  readonly effectiveResetsAt?: string;
  readonly observedAt: string;
}

/** Accounts whose figures make one entry, and where their windows are. */
interface Scope {
  readonly provider: string;
  readonly accounts: readonly PoolAccount[];
  readonly modelIds: readonly string[] | undefined;
  readonly limitsOf: (account: PoolAccount) => Limits | undefined;
  /** An account of the vendor might be eligible but its list is unread: nothing is shown as a share. */
  readonly unresolved: boolean;
}

interface Member {
  readonly account: PoolAccount;
  readonly window: Window;
  readonly observedAt: number | undefined;
}

const round = (value: number) => Math.round(value * 100) / 100;

const mean = (values: readonly (number | undefined)[]) => {
  let sum = 0;
  for (const value of values) {
    if (value === undefined) {
      return null;
    }
    sum += value;
  }
  return values.length === 0 ? null : round(sum / values.length);
};

/** The earliest of instants, only when every one is there (and, if asked, still ahead). */
const earliest = (
  instants: readonly (number | undefined)[],
  after?: number
) => {
  let first = Number.POSITIVE_INFINITY;
  for (const at of instants) {
    if (at === undefined || (after !== undefined && at <= after)) {
      return;
    }
    first = Math.min(first, at);
  }
  return instants.length === 0 ? undefined : isoOf(first);
};

/** The account's spent weekly windows that block its session, in this scope or account-wide. */
const weeklyBlocks = (scope: Scope, account: PoolAccount) => {
  const scoped = scope.limitsOf(account);
  const windows =
    scoped === account.limits
      ? account.limits.windows
      : [...account.limits.windows, ...(scoped?.windows ?? [])];
  return windows.filter(
    (window) =>
      isSpent(window) && blocksSession(scope.provider, window, account.plan)
  );
};

/** A clock an account's refill rests on: undefined when it is missing or already past. */
const ahead = (instant: string | undefined, now: number) => {
  const at = msOf(instant);
  return at === undefined || at <= now ? undefined : at;
};

/**
 * A session's usage after a spent week, and when it refills: undefined when any clock it needs is
 * missing or stale, each checked before the later one is taken.
 */
const effectiveOf = (
  scope: Scope,
  meaning: WindowMeaning,
  member: Member,
  now: number
) => {
  const { account, window } = member;
  const blocks = meaning.kind === "session" ? weeklyBlocks(scope, account) : [];
  if (blocks.length === 0) {
    return { refill: msOf(window.resetsAt), used: window.usedPercent };
  }
  // The week unlocks when the last spent week resets; a spent session also waits for its own reset.
  const clocks = blocks.map((block) => ahead(block.resetsAt, now));
  if (isSpent(window)) {
    clocks.push(ahead(window.resetsAt, now));
  }
  const refill = clocks.includes(undefined)
    ? undefined
    : Math.max(...clocks.map((at) => at ?? 0));
  return { refill, used: 100 };
};

const figureOf = (
  scope: Scope,
  meaning: WindowMeaning,
  member: Member,
  now: number
): Figure => {
  const effective = effectiveOf(scope, meaning, member, now);
  return {
    effectiveUsed: effective.used,
    observedAt: member.observedAt,
    refill: effective.refill,
    resetsAt: msOf(member.window.resetsAt),
    used: member.window.usedPercent,
  };
};

const entryOf = (
  scope: Scope,
  meaning: WindowMeaning,
  reporters: readonly Member[],
  withheld: boolean,
  now: number
): DisplayWindow => {
  const counted = perAllowance(
    reporters.map(
      (member) =>
        [
          allowanceOf(member.account),
          figureOf(scope, meaning, member, now),
        ] as const
    )
  );
  const resetsAt = withheld
    ? undefined
    : earliest(counted.map((figure) => figure.resetsAt));
  const effectiveResetsAt = withheld
    ? undefined
    : earliest(
        counted.map((figure) => figure.refill),
        now
      );
  const observed = Math.min(
    ...counted.map((figure) => figure.observedAt ?? Number.POSITIVE_INFINITY)
  );
  return {
    ...meaning,
    provider: scope.provider,
    effectiveUsedPercent: withheld
      ? null
      : mean(counted.map((figure) => figure.effectiveUsed)),
    usedPercent: withheld ? null : mean(counted.map((figure) => figure.used)),
    weighting: "assumed_equal",
    observedAt: isoOf(Number.isFinite(observed) ? observed : now),
    ...present({ effectiveResetsAt, modelIds: scope.modelIds, resetsAt }),
  };
};

/** The entries of one scope: per window name, one per period and duration (never pooled across). */
const entriesOf = (scope: Scope, now: number) => {
  const names = new Set<string>();
  for (const account of scope.accounts) {
    for (const window of scope.limitsOf(account)?.windows ?? []) {
      names.add(window.name);
    }
  }
  const entries: { name: string; window: DisplayWindow }[] = [];
  for (const name of names) {
    const groups = new Map<
      string,
      { meaning: WindowMeaning; members: Member[] }
    >();
    let missing = false;
    for (const account of scope.accounts) {
      const limits = scope.limitsOf(account);
      const window = limits?.windows.find((each) => each.name === name);
      if (window === undefined) {
        missing = true;
        continue;
      }
      const meaning = meaningOf(scope.provider, window, account.plan);
      const key = JSON.stringify([
        meaning.id,
        meaning.kind,
        meaning.windowDurationMins,
      ]);
      const group = groups.get(key) ?? { members: [], meaning };
      group.members.push({
        account,
        observedAt: msOf(limits?.observedAt),
        window,
      });
      groups.set(key, group);
    }
    for (const { members, meaning } of groups.values()) {
      entries.push({
        name,
        window: entryOf(
          scope,
          meaning,
          members,
          missing || scope.unresolved,
          now
        ),
      });
    }
  }
  return entries;
};

/** The scopes of one vendor: account-wide by the sets of accounts behind models, then per model. */
const scopesOf = (
  reading: PoolReading,
  provider: string,
  visible: readonly string[]
): Scope[] => {
  const unresolved = unreadAccounts(reading).some(
    (account) => account.kind === provider
  );
  const byModel = visible.flatMap((model) => {
    const accounts = eligibleFor(reading, model).filter(
      (account) => account.kind === provider
    );
    return accounts.length === 0 ? [] : [{ accounts, model }];
  });
  const partitions = new Map<
    string,
    { accounts: PoolAccount[]; models: string[] }
  >();
  for (const { accounts, model } of byModel) {
    const key = JSON.stringify(accounts.map((account) => account.index));
    const partition = partitions.get(key) ?? { accounts, models: [] };
    partition.models.push(model);
    partitions.set(key, partition);
  }
  const split = partitions.size > 1;
  const accountWide = [...partitions.values()].map(
    ({ accounts, models }): Scope => ({
      accounts,
      limitsOf: (account) => account.limits,
      modelIds: split ? models : undefined,
      provider,
      unresolved,
    })
  );
  const perModel = byModel.map(({ accounts, model }): Scope => ({
    accounts,
    limitsOf: (account) => account.modelLimits[model],
    modelIds: [model],
    provider,
    unresolved,
  }));
  return [...accountWide, ...perModel];
};

// Break ties between equal names without depending on account order, model order or usage.
// For otherwise identical scopes, scopesOf always emits account-wide before per-model.
const scopeKey = (window: DisplayWindow) =>
  JSON.stringify([
    window.provider,
    window.modelIds?.toSorted() ?? "",
    window.windowDurationMins,
  ]);

/** Every display window for the models the key sees. */
export const displayFor = (
  reading: PoolReading,
  visible: readonly string[],
  now: number
): DisplayWindow[] => {
  const models = [...new Set(visible)];
  const providers = new Set(
    models.flatMap((model) =>
      eligibleFor(reading, model).map((account) => account.kind)
    )
  );
  const entries = [...providers].flatMap((provider) =>
    scopesOf(reading, provider, models).flatMap((scope) =>
      entriesOf(scope, now)
    )
  );
  const unknown = entries
    .filter(({ window }) => window.constraint === "unknown")
    .toSorted(
      (a, b) =>
        Order.String(a.name, b.name) ||
        Order.String(scopeKey(a.window), scopeKey(b.window))
    );
  for (const [index, entry] of unknown.entries()) {
    entry.window = { ...entry.window, id: `${entry.window.id}_${index + 1}` };
  }
  return entries.map(({ window }) => window);
};
