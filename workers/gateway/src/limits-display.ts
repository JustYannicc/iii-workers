// The display windows: per vendor, window and model scope, the share of the pool's allowance used,
// raw and after a spent week blocks a session. Pure, and never used for recovery. Equal weights,
// each shared allowance once: an estimate (`assumed_equal`), withheld (null) when any account it
// counts has no figure.
import { present } from "./fields.ts";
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

/** The allowance behind an account: its subscription when known, else the account itself. */
const allowanceOf = (account: PoolAccount) => {
  const email = account.email?.trim().toLowerCase();
  return email === undefined || email === ""
    ? `account:${account.index}`
    : `${account.kind}:${email}`;
};

/** One member per allowance: of accounts that share one, the newest figure. */
const perAllowance = (members: readonly Member[]) => {
  const chosen = new Map<string, Member>();
  for (const member of members) {
    const key = allowanceOf(member.account);
    const kept = chosen.get(key);
    if (
      kept === undefined ||
      (member.observedAt ?? 0) > (kept.observedAt ?? 0)
    ) {
      chosen.set(key, member);
    }
  }
  return [...chosen.values()];
};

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

/** A session's usage after a spent week, and when it refills: undefined when a clock is missing. */
const effectiveOf = (scope: Scope, meaning: WindowMeaning, member: Member) => {
  const { account, window } = member;
  const sessionReset = msOf(window.resetsAt);
  const blocks = meaning.kind === "session" ? weeklyBlocks(scope, account) : [];
  if (blocks.length === 0) {
    return { refill: sessionReset, used: window.usedPercent };
  }
  // The week unlocks when the last spent week resets; unknown if any of them has no reset.
  const weekResets = blocks.map((block) => msOf(block.resetsAt));
  const weekReset = weekResets.includes(undefined)
    ? undefined
    : Math.max(...weekResets.map((at) => at ?? 0));
  if (!isSpent(window)) {
    return { refill: weekReset, used: 100 };
  }
  const refill =
    weekReset === undefined || sessionReset === undefined
      ? undefined
      : Math.max(weekReset, sessionReset);
  return { refill, used: 100 };
};

const entryOf = (
  scope: Scope,
  meaning: WindowMeaning,
  reporters: readonly Member[],
  withheld: boolean,
  now: number
): DisplayWindow => {
  const counted = perAllowance(reporters);
  const effective = counted.map((member) =>
    effectiveOf(scope, meaning, member)
  );
  const resetsAt = withheld
    ? undefined
    : earliest(counted.map((member) => msOf(member.window.resetsAt)));
  const effectiveResetsAt = withheld
    ? undefined
    : earliest(
        effective.map(({ refill }) => refill),
        now
      );
  const observed = Math.min(
    ...counted.map((member) => member.observedAt ?? Number.POSITIVE_INFINITY)
  );
  return {
    ...meaning,
    provider: scope.provider,
    effectiveUsedPercent: withheld
      ? null
      : mean(effective.map(({ used }) => used)),
    usedPercent: withheld
      ? null
      : mean(counted.map((member) => member.window.usedPercent)),
    weighting: "assumed_equal",
    observedAt: isoOf(Number.isFinite(observed) ? observed : now),
    ...present({ effectiveResetsAt, modelIds: scope.modelIds, resetsAt }),
  };
};

/** The entries of one scope: per window name, one per period and duration (never pooled across). */
const entriesOf = (scope: Scope, now: number): DisplayWindow[] => {
  const names = new Set<string>();
  for (const account of scope.accounts) {
    for (const window of scope.limitsOf(account)?.windows ?? []) {
      names.add(window.name);
    }
  }
  const entries: DisplayWindow[] = [];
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
      entries.push(
        entryOf(scope, meaning, members, missing || scope.unresolved, now)
      );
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
  return [...providers].flatMap((provider) =>
    scopesOf(reading, provider, models).flatMap((scope) =>
      entriesOf(scope, now)
    )
  );
};
