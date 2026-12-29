// What of the lists is kept for the person's next visit in this tab: everything but where a sign-in
// stands and the addresses that sign in or allow. That a sign-in is open, could not be confirmed or
// waits for the person's Allow, or that the account is being removed, is true only of the moment it
// was read, so the page's memory never holds it: such an account comes back with its name and no
// state at all. The same goes for a check that was still running.
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { connectionState, live, standingOf } from "iii-effect-ui";
import type { Visit } from "iii-effect-ui";

import type { StepRow } from "./steps.ts";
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

/**
 * When the console's connection was last made, in epoch milliseconds, for as long as it stands. What
 * was read before then may lack what changed while it was away.
 */
export const connectedSince = Atom.make((get) =>
  get(connectionState) === "connected" ? Date.now() : undefined
).pipe(Atom.keepAlive);

/**
 * A read that keeps itself current, of which the page's memory sees only what `leaves` makes of each
 * answer. This visit shows the answers whole; the map from one to the other ends with the page.
 */
export const keepingOnly = <A extends object, E>(
  leaves: (whole: A) => A,
  ...[read, refreshOn, options]: Parameters<typeof live<A, E>>
) => {
  const wholes = Atom.make(() => new WeakMap<A, A>()).pipe(Atom.keepAlive);
  const kept = live<A, E>(
    (get) => {
      const whole = get.once(wholes);
      return read(get).pipe(
        Effect.map((answer) => {
          const left = leaves(answer);
          whole.set(left, answer);
          return left;
        })
      );
    },
    refreshOn,
    options
  );
  return Atom.transform(kept, (get, answers) => {
    // From the start of the visit: asked for only later, it would date the connection too late.
    get.mount(connectedSince);
    return AsyncResult.map(
      get(answers),
      (left) => get.once(wholes).get(left) ?? left
    );
  });
};

/** The account as it is kept, with no state where `isUnsaid` or where something with it is under way. */
const accountForNextVisit = (account: Account, isUnsaid: boolean): Account => {
  // A website sign-in kept beside a session that works says nothing against the account's state. What
  // a worker asked for ahead stands for an hour and says for whom it is.
  const {
    inputs_ahead: _ahead,
    kept_sign_in: _kept,
    sign_in_url: _address,
    use_checking: _checking,
    use_missing: _missing,
    ...kept
  } = account;
  if (
    !isUnsaid &&
    account.signing_in === undefined &&
    account.not_confirmed === undefined &&
    account.proof !== "checking" &&
    account.use_checking === undefined &&
    // Never confirmed so far, which the page shows as a check that goes on.
    !(account.proof === "unreachable" && account.proved_at === undefined) &&
    account.removing === undefined
  ) {
    return kept;
  }
  // Why it needs its person, what went wrong and when it ends are of the same sign-in.
  const {
    ends: _ends,
    last_error: _error,
    not_confirmed: _unconfirmed,
    proof: _proof,
    reason: _reason,
    removing: _going,
    signing_in: _open,
    trouble: _trouble,
    ...rest
  } = kept;
  return { ...rest, unsaid: true };
};

/** A service without the pages it opens and what it says of an Allow: both are asked for again. */
const serviceForNextVisit = ({
  declared,
  sign_in_url: _address,
  ...service
}: ServiceEntry): ServiceEntry => {
  if (declared === undefined) {
    return service;
  }
  const {
    review_accounts: _allow,
    review_unknown_accounts: _unchecked,
    ...rest
  } = declared;
  return { ...service, declared: rest };
};

const named = (suite: string, account: string): string =>
  JSON.stringify([suite, account]);

/** The lists with no address that signs in or allows anything, and nothing of a sign-in. */
export const forNextVisit = (lists: Snapshot): Snapshot => {
  const reviewed = new Set(
    lists.services.flatMap(({ declared, suite }) =>
      [
        ...(declared?.review_accounts ?? []).map(({ account }) => account),
        ...(declared?.review_unknown_accounts ?? []),
      ].map((account) => named(suite, account))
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

/**
 * This machine's services without what their workers say of the moment, such as a sign-in that did
 * not finish and may have left a session, or one that waits for the person to say whose it is.
 */
export const stepsForNextVisit = ({
  services,
}: {
  readonly services: readonly StepRow[];
}) => ({
  services: services.map(
    ({ note: _note, unconfirmed: _waits, ...service }) => service
  ),
});
