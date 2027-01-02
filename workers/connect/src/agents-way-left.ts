// Where the choices of how agents reach an account are kept, by the account's id, and what becomes of
// one whose account lost its id: it stays that account's where that is sure, and while nobody can
// say whose it is, no account that may be it counts as one nobody chose for.
import { Effect, Option } from "effect";

import { accountsOf, everyAccountOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsSuiteOf } from "./apart.ts";
import { KeptAgentsWay } from "./contracts.ts";
import { collection } from "./records.ts";

export const ways = collection("connect.agents-way", KeptAgentsWay);
/** What a choice is found by. */
export type Account = Pick<
  AccountRecord,
  "account_id" | "connected_at" | "identity" | "service"
>;

const isAnothers = (kept: KeptAgentsWay, { identity }: Account) =>
  kept.identity.id !== identity.id && kept.identity.name !== identity.name;

/** Missing ids can be repaired while listing. Check who still has an id after reading the choice keys. */
export const unclaimedWays = Effect.gen(function* unclaimedWays() {
  const keys = yield* ways.keys;
  const accounts = keys.length === 0 ? [] : yield* accountsOf();
  const ids = new Set(accounts.map((each) => each.account_id));
  const remaining = yield* Effect.forEach(
    keys.filter((key) => !ids.has(key)),
    (key) => ways.read(key),
    { concurrency: 8 }
  );
  return {
    accounts,
    isUnread: remaining.some((read) => read._tag === "unreadable"),
    choices: remaining.flatMap((read) =>
      read._tag === "present" && read.value.agents_use === "tools"
        ? [read.value]
        : []
    ),
  };
});

/**
 * For an account nobody chose for under the id it has: the choices on the tools kept under an id no
 * account has any more. A connect from before ids writes a record back without one, and the next
 * read gives it another. `own` is the one that is surely this account's: the only one, and it was
 * connected at the same moment as this account and no other. Otherwise, while one may be this
 * account's or cannot be read, nobody can say.
 */
export const leftOverFor = Effect.fnUntraced(function* leftOverFor(
  record: Account,
  unclaimed?: typeof unclaimedWays
) {
  const { accounts, isUnread, choices } = yield* unclaimed ?? unclaimedWays;
  const left = choices.filter(
    (choice) => choice.suite === record.service && !isAnothers(choice, record)
  );
  const [only, ...others] = left;
  const isOwn =
    !isUnread &&
    others.length === 0 &&
    only?.connected_at === record.connected_at &&
    accounts.filter(
      (each) =>
        each.service === record.service &&
        each.connected_at === record.connected_at
    ).length === 1;
  return isOwn
    ? { isUnsure: false, left, own: only }
    : { isUnsure: isUnread || only !== undefined, left };
});

/**
 * Each round of checks: gives an account that lost its id the choice that is surely its own, under the
 * id it has now, and forgets what a removal could not. While an account of the suite does not read or
 * has no id yet, or one nobody chose for may be the account a choice is left from, it stays.
 */
export const sweepAgentsWays = Effect.gen(function* sweepAgentsWays() {
  const kept = yield* ways.list;
  const chosenFor = new Set(kept.map((chosen) => chosen.account_id));
  for (const suite of new Set(kept.map((chosen) => chosen.suite))) {
    if (agentsSuiteOf(suite) === undefined) {
      continue;
    }
    const all = Option.getOrUndefined(yield* everyAccountOf(suite));
    if (
      all === undefined ||
      all.some((each) => each.account_id === undefined)
    ) {
      continue;
    }
    const unsure: AccountRecord[] = [];
    for (const account of all) {
      const { account_id: id } = account;
      if (id === undefined || chosenFor.has(id)) {
        continue;
      }
      const { isUnsure, own } = yield* leftOverFor(account);
      if (own !== undefined) {
        // Never over a choice made for it since.
        yield* ways.create(id, { ...own, account_id: id });
      } else if (isUnsure) {
        unsure.push(account);
      }
    }
    for (const chosen of kept) {
      if (
        chosen.suite === suite &&
        !all.some((each) => each.account_id === chosen.account_id) &&
        (chosen.agents_use === "api" ||
          unsure.every((account) => isAnothers(chosen, account)))
      ) {
        yield* ways.takeIf(
          chosen.account_id,
          (current) =>
            current.account_id === chosen.account_id && current.suite === suite
        );
      }
    }
  }
});
