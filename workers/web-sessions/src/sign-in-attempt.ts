// A start replaces the last attempt under the lock that protects the account's session.

import { Effect, Option } from "effect";

import { now } from "./account-of.ts";
import { NotAllowed } from "./contracts.ts";
import type { Login, Site } from "./contracts.ts";
import { loginAllowed, releaseUnused } from "./logins.ts";
import { looksLeft } from "./looks-again.ts";
import {
  findAccount,
  saveAccount,
  stillCurrent,
  stillConnected,
  withoutReason,
} from "./records.ts";
import type { Account } from "./records.ts";
import { noteAccount } from "./registry.ts";
import { withSessionLock } from "./session-lock.ts";
import { FIX } from "./session.ts";
import { backOf, retireWait } from "./sign-in-ready.ts";
import { Sessions } from "./store.ts";

/**
 * What an account is again when its new sign-in is ended before it connects: as it was, its session
 * untouched. One that signs in again and again goes back to before the first of them, which the
 * wait it retires remembers; after a restart nothing does, and undefined says so.
 */
const backTo = (
  site: string,
  account: string,
  before: Option.Option<Account>
) =>
  Effect.gen(function* back() {
    if (Option.isNone(before)) {
      return {
        account,
        checked_at: yield* now,
        fix: FIX.never_signed_in,
        site,
        state: "needs_person",
        why: "never_signed_in",
      } satisfies Account;
    }
    const { value } = before;
    if (value.state === "signing_in") {
      return backOf(value);
    }
    return value.state === "connected" ? stillConnected(value) : value;
  });

export const beginSignIn = (
  site: Site,
  account: string,
  again: boolean | undefined,
  login: Login | undefined,
  attempt: string,
  opening?: string
) =>
  Effect.gen(function* begin() {
    const { id } = site;
    const before = yield* findAccount(id, account);
    const connected = Option.exists(before, (row) => row.state === "connected");
    if (again !== true && connected) {
      return yield* new NotAllowed({
        site: id,
        reason:
          "This account is already connected. Choose Reconnect to sign in again.",
      });
    }
    const { claim } = yield* Sessions;
    if (claim !== undefined) {
      yield* claim(id, account, opening);
    }
    if (login !== undefined) {
      yield* loginAllowed(site, account, login, true);
    }
    // The account counts for the site from now on: its hosts stay while it is signed in.
    yield* noteAccount(id, account, true);
    const previous = Option.getOrElse(before, () => ({
      account,
      site: id,
      state: "signing_in" as const,
    }));
    // A manual retry keeps the last successful check until the tab succeeds.
    const pending: Account =
      login === undefined && connected
        ? { ...stillConnected(previous), state: "connected", attempt }
        : { ...withoutReason(previous), state: "signing_in", attempt };
    const rec = login === undefined ? pending : { ...pending, login };
    // Read before the swap below retires the wait that may remember it.
    const back = yield* backTo(id, account, before);
    // Once the swap succeeds, finish the retired tab before observers read the new state.
    const replaced = Option.getOrUndefined(before)?.attempt;
    yield* saveAccount(
      rec,
      before,
      replaced === undefined ? undefined : () => retireWait(before, "replaced")
    );
    return { back, before, rec };
  }).pipe(withSessionLock(site.id, account));

/**
 * Undoes what a sign-in wrote before the gate refused it (its route was changed during the call,
 * so the site was never reached): the account record as it was, for an account that was not there
 * its place among the site's accounts, and a login only this sign-in bound.
 */
export const putBack = (
  rec: Account,
  before: Option.Option<Account>,
  login: Login | undefined
) =>
  Effect.gen(function* undo() {
    const { site, account } = rec;
    const previous = Option.getOrUndefined(before)?.login;
    // A newer start owns the record now, and what it holds or may still restore is its own:
    // nothing is given back here. Holding a reference nobody names is safer than releasing
    // one a record still names; forgetting the account gives back what it names then.
    if (!(yield* stillCurrent(rec))) {
      return;
    }
    if (Option.isNone(before)) {
      // Never a delete: one that times out can land after a newer sign-in and erase it. The
      // login whose references go back below is not kept on it.
      const { login: _given, ...unbound } = withoutReason(rec);
      yield* saveAccount(
        {
          ...unbound,
          checked_at: yield* now,
          state: "needs_person",
          why: "sign_in_unavailable",
          fix: FIX.sign_in_unavailable,
        },
        Option.some(rec)
      );
    } else if (before.value.state === "signing_in") {
      // Starting this attempt retired the previous wait. It cannot be restored.
      yield* saveAccount(
        {
          ...withoutReason(before.value),
          checked_at: yield* now,
          state: "needs_person",
          why: "sign_in_unavailable",
          fix: FIX.sign_in_unavailable,
        },
        Option.some(rec)
      );
    } else {
      const previousAccount =
        before.value.state === "connected"
          ? stillConnected(before.value)
          : before.value;
      const looks = yield* looksLeft(previousAccount);
      yield* saveAccount(previousAccount, Option.some(rec), undefined, looks);
    }
    yield* releaseUnused(site, account, login, [previous]);
  }).pipe(withSessionLock(rec.site, rec.account));
