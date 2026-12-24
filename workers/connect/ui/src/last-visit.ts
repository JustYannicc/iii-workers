// What of the lists is kept for the person's next visit in this tab: everything but where a sign-in
// stands. That one is open, or could not be confirmed, is true only of the moment it was read, so
// the page's memory never holds it: such an account comes back with its name and no state at all.
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { standingOf } from "iii-effect-ui";
import type { Visit } from "iii-effect-ui";

import type { Account, Snapshot } from "./suites.ts";

/**
 * Whether what a read shows is from before this visit. A later read of this visit that fails leaves
 * what it showed usable, as it always was: the page says that it may be out of date.
 */
export const isOld = <A, E>(
  result: AsyncResult.AsyncResult<A, E>,
  now: Visit
): boolean => {
  const standing = standingOf(result, now);
  return "at" in standing && standing.at < now.began;
};

const forNextVisitOf = (account: Account): Account => {
  if (account.signing_in === undefined && account.not_confirmed === undefined) {
    return account;
  }
  // Why it needs its person and when it ends are of the same sign-in.
  const {
    ends: _ends,
    not_confirmed: _unconfirmed,
    reason: _reason,
    signing_in: _open,
    ...rest
  } = account;
  return { ...rest, unsaid: true };
};

export const forNextVisit = (lists: Snapshot): Snapshot => ({
  ...lists,
  accounts: lists.accounts.map(forNextVisitOf),
});
