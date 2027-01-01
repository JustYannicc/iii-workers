// Which accounts to read when none were named. Only a confirmed absence of a channel
// excludes one. The read itself still checks before asking for the account's own things.
import { isServiceAccount, listAccounts } from "connect/contracts";
import type { ServiceAccountRow } from "connect/contracts";
import { Clock, Context, Effect } from "effect";
import { call } from "iii-effect";
import { ownerOf } from "removed-accounts";
import type { Kept, Owner } from "removed-accounts";

import { checkChannel } from "./api.ts";
import { service } from "./service.ts";
import { settings } from "./settings.ts";

const HOUR = 60 * 60 * 1000;

interface Checked {
  readonly hasChannel: boolean;
  readonly owner: Owner;
  readonly until: number;
}

export const AccountChecks = Context.Reference<Map<string, Checked>>(
  "youtube/AccountChecks",
  { defaultValue: () => new Map() }
);

export const channelChecks: Kept = {
  owners: AccountChecks.pipe(
    Effect.map((checked) => [...checked.values()].map(({ owner }) => owner))
  ),
  forget: ({ account_id }) =>
    Effect.gen(function* forgetCheck() {
      const checked = yield* AccountChecks;
      checked.delete(account_id);
    }),
};

/** Connect gives the stable id only on the individual account, never in its list. */
const includeAccount = (
  { account, status }: ServiceAccountRow,
  charged: Effect.Effect<void>
) =>
  Effect.gen(function* check() {
    if (status !== "connected") {
      return true;
    }
    const owner = ownerOf(yield* service.find(account));
    const checked = yield* AccountChecks;
    const known = owner && checked.get(owner.account_id);
    const now = yield* Clock.currentTimeMillis;
    if (known !== undefined && now < known.until) {
      return known.hasChannel;
    }
    const hasChannel = yield* checkChannel(account, charged);
    if (owner !== undefined) {
      checked.set(owner.account_id, {
        hasChannel,
        owner,
        until: now + (hasChannel ? 24 : 1) * HOUR,
      });
    }
    return hasChannel;
  }).pipe(Effect.orElseSucceed(() => true));

export const accountsToRead = Effect.gen(function* discoverAccounts() {
  const { accounts } = yield* call(listAccounts, {
    delivery: false,
    service: service.id,
  });
  const { concurrency } = yield* settings.get;
  let units = 0;
  const charged = Effect.sync(() => {
    units += 1;
  });
  const included = yield* Effect.filter(
    accounts
      .filter(isServiceAccount)
      .filter((row) => row.services.includes(service.id))
      .toSorted((a, b) => Number(b.default) - Number(a.default)),
    (row) => includeAccount(row, charged),
    { concurrency }
  );
  return { accounts: included.map(({ account }) => account), units };
});
