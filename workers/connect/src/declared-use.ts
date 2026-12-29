// What connect knows of the use of each account a declared copy is for (declared-in-use.ts). It hangs on
// the account as it is now: whatever makes it void puts another in its place, with nothing said of it.
// So an answer or a second look that is still on its way for what was there before changes nothing, and
// an account no answer was about is not said to be used.
import { Clock, Context, Effect, Layer } from "effect";
import type { Deferred, Option, Scope } from "effect";

import { keyOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { credentialOf } from "./credential-parts.ts";
import { KNOWN_MS } from "./last-answers.ts";
import type { Acting } from "./shared-answers.ts";

/** What is known of an account's use. Times are epoch ms. */
export interface AccountUse {
  /** Second looks that asked its service since something was last found of its use. */
  asks: number;
  /** What an answer about it rests on: its sign-in or key, and its name. */
  readonly basis: string;
  /** A look found that the worker does not act as it, and no answer since had it. */
  found: boolean;
  handedAt: number;
  /** No other has it, one put in its place included. */
  readonly id: number;
  /** When its last second look began: -Infinity before one did, after one failed, and once it is used. */
  lookedAt: number;
  /** What the last answer said of it: none yet, that it was missing, or that the worker did not say. */
  said: "missing" | "unknown" | "used" | undefined;
  /** When that answer was asked for. */
  saidAt: number;
  /** When an answer that had it was last asked for. */
  usedAt: number;
  /** The worker that is to act as it. */
  readonly worker: string;
}

/** An account whose copy the worker should act with. */
export interface Expected {
  readonly key: string;
  readonly record: AccountRecord;
  readonly use: AccountUse;
}

export interface Look {
  /** What the worker says once the copies were handed over again: all that anybody waits for. */
  readonly answer: Deferred.Deferred<Option.Option<Acting>>;
  /** The accounts it is of. */
  readonly of: ReadonlySet<AccountUse>;
}

export class InUse extends Context.Service<
  InUse,
  {
    /** By the service's id and the account's. */
    readonly accounts: Map<string, AccountUse>;
    /** How often in a row an account's copy could not be handed over, by the same. */
    readonly missed: Map<string, number>;
    /** The second looks going on now. */
    readonly looks: Set<Look>;
    readonly scope: Scope.Scope;
  }
>()("connect/InUse") {}

export const inUseLayer = Layer.effect(
  InUse,
  Effect.gen(function* inUse() {
    const scope = yield* Effect.scope;
    return InUse.of({
      accounts: new Map(),
      looks: new Set(),
      missed: new Map(),
      scope,
    });
  })
);

let made = 0;

/** One nothing was said of yet. */
const unsaid = (
  of: Pick<AccountUse, "basis" | "worker"> & Partial<AccountUse>
): AccountUse => {
  made += 1;
  return {
    asks: 0,
    found: false,
    handedAt: -Infinity,
    lookedAt: -Infinity,
    ...of,
    id: made,
    said: undefined,
    saidAt: -Infinity,
    usedAt: -Infinity,
  };
};

/** Whether a second look at an account goes on. */
export const isLookedAt = (looks: ReadonlySet<Look>, use: AccountUse) =>
  [...looks].some((look) => look.of.has(use));

/**
 * Another in its place, for the same sign-in: its worker is asked again, with a second look of its own.
 * A finding stands until an answer has the account.
 */
const inPlaceOf = ({ asks, basis, found, handedAt, worker }: AccountUse) =>
  unsaid({ asks, basis, found, handedAt, worker });

/** Tells an account from any other, one that had its name before included. */
export const useKey = (
  service: string,
  { account, account_id, service: suite }: AccountRecord
) => `${service} ${account_id ?? keyOf(suite, account)}`;

/** These accounts of a service's copies, each with what is known of it. Any other's is forgotten. */
export const expectedFor = Effect.fnUntraced(function* expectedFor(
  service: string,
  worker: string,
  records: readonly AccountRecord[]
) {
  const { accounts } = yield* InUse;
  const now = yield* Clock.currentTimeMillis;
  const expected = new Map<string, Expected>();
  for (const record of records) {
    const key = useKey(service, record);
    const basis = JSON.stringify([record.title, credentialOf(record)]);
    let use = accounts.get(key);
    if (use?.basis !== basis) {
      // A finding stands until the copy is written anew: forgetUse takes it away then.
      use = unsaid({ basis, found: use?.found === true, worker });
    } else if (use.said !== undefined && now - use.saidAt >= KNOWN_MS) {
      use = inPlaceOf(use);
    }
    accounts.set(key, use);
    expected.set(key, { key, record, use });
  }
  for (const key of accounts.keys()) {
    if (key.startsWith(`${service} `) && !expected.has(key)) {
      accounts.delete(key);
    }
  }
  return [...expected.values()];
});

/** What was said of these is void: they were checked. */
export const voidUses = Effect.fnUntraced(function* voidUses(
  expected: readonly Expected[]
) {
  const { accounts } = yield* InUse;
  for (const { key, use } of expected) {
    accounts.set(key, inPlaceOf(use));
  }
});

/** These workers connected again: whatever they said before is void. */
export const voidUsesOf = Effect.fnUntraced(function* voidUsesOf(
  workers: ReadonlySet<string>
) {
  const { accounts } = yield* InUse;
  for (const [key, use] of accounts) {
    if (workers.has(use.worker)) {
      accounts.set(key, inPlaceOf(use));
    }
  }
});

/**
 * A service's copy is another account's or sign-in's now, was taken back, or is there anew: what was
 * known of the account's use, a finding included, was of another copy. One without an id is any of the service's.
 */
export const forgetUse = Effect.fnUntraced(function* forgetUse(
  service: string,
  account: string | undefined
) {
  const { accounts } = yield* InUse;
  for (const [key, { basis, worker }] of accounts) {
    if (
      key.startsWith(`${service} `) &&
      (account === undefined || key === `${service} ${account}`)
    ) {
      // Never none: a page may show the account, and followUses asks only about those there are.
      accounts.set(key, unsaid({ basis, worker }));
    }
  }
});

/** Whether every account known of a service's copies is known to be used, by an answer that still counts. */
export const areUsed = (
  accounts: ReadonlyMap<string, AccountUse>,
  service: string,
  now: number
) =>
  [...accounts].every(
    ([key, { said, saidAt }]) =>
      !key.startsWith(`${service} `) ||
      (said === "used" && now - saidAt < KNOWN_MS)
  );

/** Whether what is known of an account is still kept, or another is in its place. */
export const isKept = (
  accounts: ReadonlyMap<string, AccountUse>,
  { key, use }: Expected
) => accounts.get(key) === use;

/** Notes what an answer says of each account. One asked for before what is known says nothing of it. */
export const note = (
  expected: readonly Expected[],
  { asked_at, ids }: Acting
): void => {
  for (const { record, use } of expected) {
    if (asked_at >= use.saidAt) {
      use.saidAt = asked_at;
      use.said = ids.has(record.identity.id) ? "used" : "missing";
      if (use.said === "used") {
        use.asks = 0;
        use.found = false;
        use.lookedAt = -Infinity;
        use.usedAt = asked_at;
      }
    }
  }
};

/** Notes that the worker, asked at this time, did not say. */
export const noteSilence = (
  expected: readonly Expected[],
  asked_at: number
): void => {
  for (const { use } of expected) {
    if (asked_at >= use.saidAt) {
      use.saidAt = asked_at;
      use.said = use.said === "missing" ? "missing" : "unknown";
    }
  }
};
