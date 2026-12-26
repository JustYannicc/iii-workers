// A manager ends one open sign-in for its person, who chose to stop: the tab closes, and the account
// is what it was before. Never by closing the tab alone, which has the site asked once more whether
// the person is in, and may connect the account they just cancelled.
import { Effect, Option } from "effect";
import { asUnit, EvlogLogger, implement } from "iii-effect";

import { endSignIn } from "./account-contracts.ts";
import { now, siteFor } from "./account-of.ts";
import { NotAllowed } from "./contracts.ts";
import { releaseUnused } from "./logins.ts";
import { looksLeft } from "./looks-again.ts";
import { isManager } from "./owners.ts";
import {
  announce,
  backOf,
  findAccount,
  publicState,
  sameAccount,
  saveAccount,
  stillConnected,
  wasRefused,
  withoutReason,
} from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { FIX } from "./session.ts";
import { endWait, retireWait } from "./sign-in-ready.ts";
import { afterGone, waitsOnNothing } from "./unconfirmed-functions.ts";

/** The account without the sign-in that is open now. */
const before = (rec: Account) =>
  Effect.gen(function* was() {
    if (rec.state === "connected") {
      return stillConnected(rec);
    }
    const back = backOf(rec);
    // None after a sign-in before this one that was cut off, as by a restart: it did not finish.
    return (
      back ??
      ({
        ...withoutReason(rec),
        checked_at: yield* now,
        fix: FIX.sign_in_incomplete,
        state: "needs_person",
        why: "sign_in_incomplete",
      } satisfies Account)
    );
  });

/** Whether the account is kept as `was`, though its save got no answer. */
const hasLanded = (was: Account) =>
  findAccount(was.site, was.account).pipe(
    Effect.map(Option.exists((kept) => sameAccount(kept, was))),
    Effect.orElseSucceed(() => false)
  );

const putBack = (rec: Account) =>
  Effect.gen(function* back() {
    const was = yield* before(rec);
    const looks = yield* looksLeft(was);
    const retired = retireWait(Option.some(rec), "ended");
    // No outcome is recorded for the attempt: it did not fail.
    const saved = yield* Effect.result(
      saveAccount(was, Option.some(rec), () => retired, looks)
    );
    if (saved._tag === "Failure") {
      if (wasRefused(saved.failure) || !(yield* hasLanded(was))) {
        return yield* Effect.fail(saved.failure);
      }
      yield* retired;
      yield* announce({ ...publicState(was), ...looks });
    }
    // A login only this sign-in brought is the account's no longer.
    return yield* releaseUnused(rec.site, rec.account, rec.login, [was.login]);
  });

export const endSignInLive = implement(
  endSignIn,
  ({ account, sign_in: attempt, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      const site = yield* siteFor(id, "account");
      if (!(yield* isManager)) {
        return yield* new NotAllowed({
          reason:
            "an open sign-in is ended only by an account manager (Connect, for the person)",
          site: id,
        });
      }
      const ended = yield* Effect.gen(function* end() {
        const rec = Option.getOrUndefined(yield* findAccount(id, account));
        return rec?.attempt === attempt
          ? yield* endWait(rec, putBack(rec))
          : false;
      }).pipe(withSessionLock(id, account));
      log.set({ web: { ended } });
      const left = ended
        ? yield* waitsOnNothing(site, account)
        : Option.none<Account>();
      if (Option.isSome(left)) {
        // It opens a tab, so the person's Cancel is answered first.
        yield* afterGone(site, left.value).pipe(
          asUnit(`${endSignIn.id}#after`, { web: { account, site: id } }),
          Effect.forkDetach
        );
      }
      return { ended };
    })
);
