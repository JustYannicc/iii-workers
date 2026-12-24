// What of the lists is kept for the person's next visit in this tab: everything but where a sign-in
// stands and the addresses that sign in or allow. That a sign-in is open, could not be confirmed or
// waits for the person's Allow is true only of the moment it was read, so the page's memory never
// holds it: such an account comes back with its name and no state at all.
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { standingOf } from "iii-effect-ui";
import type { Visit } from "iii-effect-ui";

import type { Account, ServiceEntry, Snapshot } from "./suites.ts";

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

/** The account as it is kept, with no state where `isUnsaid` or where a sign-in of it is under way. */
const accountForNextVisit = (account: Account, isUnsaid: boolean): Account => {
  const { sign_in_url: _address, ...kept } = account;
  if (
    !isUnsaid &&
    account.signing_in === undefined &&
    account.not_confirmed === undefined
  ) {
    return kept;
  }
  // Why it needs its person, what went wrong and when it ends are of the same sign-in.
  const {
    ends: _ends,
    last_error: _error,
    not_confirmed: _unconfirmed,
    reason: _reason,
    signing_in: _open,
    trouble: _trouble,
    ...rest
  } = kept;
  return { ...rest, unsaid: true };
};

/** A service without the pages it opens: an account's Allow page is asked for again. */
const serviceForNextVisit = ({
  declared,
  sign_in_url: _address,
  ...service
}: ServiceEntry): ServiceEntry => {
  if (declared === undefined) {
    return service;
  }
  const { review_accounts: _allow, ...rest } = declared;
  return { ...service, declared: rest };
};

const named = (suite: string, account: string): string =>
  JSON.stringify([suite, account]);

/** The lists with no address that signs in or allows anything, and nothing of a sign-in. */
export const forNextVisit = (lists: Snapshot): Snapshot => {
  const reviewed = new Set(
    lists.services.flatMap(({ declared, suite }) =>
      (declared?.review_accounts ?? []).map(({ account }) =>
        named(suite, account)
      )
    )
  );
  return {
    ...lists,
    accounts: lists.accounts.map((account) =>
      accountForNextVisit(
        account,
        // An account's service is its suite, which may be no service's own id.
        reviewed.has(named(account.service, account.account))
      )
    ),
    clients: lists.clients.map(
      ({ first_sign_ins: _first, ...client }) => client
    ),
    services: lists.services.map(serviceForNextVisit),
  };
};
