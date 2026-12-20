// A start replaces the last attempt under the lock that protects the account's session.
import { randomUUID } from "node:crypto";

import { Effect, Option } from "effect";

import { now } from "./account-of.ts";
import { withSessionLock } from "./accounts.ts";
import { NotAllowed } from "./contracts.ts";
import type { Login, Site } from "./contracts.ts";
import { loginAllowed, releaseUnused } from "./logins.ts";
import {
  findAccount,
  saveAccount,
  stillCurrent,
  withoutReason,
} from "./records.ts";
import type { Account } from "./records.ts";
import { noteAccount } from "./registry.ts";
import { FIX } from "./session.ts";
import { retireWait } from "./sign-in-ready.ts";

// Only live calls own a pending record. After a restart a check can recover it.
const active = new Set<string>();

export const activeSignIn = (rec: Account) =>
  rec.attempt !== undefined && active.has(rec.attempt);

export const newAttempt = () => {
  const attempt = randomUUID();
  const finished = Effect.sync(() => {
    active.delete(attempt);
  });
  return { attempt, finished };
};

export const beginSignIn = (
  site: Site,
  account: string,
  again: boolean | undefined,
  login: Login | undefined,
  attempt: string
) =>
  Effect.gen(function* begin() {
    const { id } = site;
    const before = yield* findAccount(id, account);
    if (
      again !== true &&
      Option.exists(before, (current) => current.state === "connected")
    ) {
      return yield* new NotAllowed({
        site: id,
        reason:
          "This account is already connected. Choose Reconnect to sign in again.",
      });
    }
    if (login !== undefined) {
      yield* loginAllowed(site, account, login, true);
    }
    // The account counts for the site from now on: its hosts stay while it is signed in.
    yield* noteAccount(id, account, true);
    const pending: Account = {
      ...withoutReason(
        Option.getOrElse(before, () => ({
          account,
          site: id,
          state: "signing_in" as const,
        }))
      ),
      state: "signing_in",
      attempt,
    };
    const rec = login === undefined ? pending : { ...pending, login };
    active.add(attempt);
    // Once the swap succeeds, finish the retired tab before observers read the new state.
    const replaced = Option.getOrUndefined(before)?.attempt;
    yield* saveAccount(
      rec,
      before,
      replaced === undefined ? undefined : () => retireWait(before, "replaced")
    );
    return { rec, before };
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
      yield* saveAccount(before.value, Option.some(rec));
    }
    yield* releaseUnused(site, account, login, [previous]);
  }).pipe(withSessionLock(rec.site, rec.account));
