// A manager ends one open sign-in for its person, who chose to stop: the tab closes, and the account
// is what it was before. Never by closing the tab alone, which has the site asked once more whether
// the person is in, and may connect the account they just cancelled.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { endSignIn } from "./account-contracts.ts";
import { now, siteFor } from "./account-of.ts";
import { NotAllowed } from "./contracts.ts";
import { releaseUnused } from "./logins.ts";
import { looksLeft } from "./looks-again.ts";
import { isManager } from "./owners.ts";
import {
  findAccount,
  saveAccount,
  stillConnected,
  withoutReason,
} from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { FIX } from "./session.ts";
import { backOf, endWait, retireWait } from "./sign-in-ready.ts";

/** The account without the sign-in that is open now. */
const before = (rec: Account) =>
  Effect.gen(function* was() {
    if (rec.state === "connected") {
      return stillConnected(rec);
    }
    const back = backOf(rec);
    // None only when a restart cut off the sign-in before this one: that one did not finish.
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

const putBack = (rec: Account) =>
  Effect.gen(function* back() {
    const next = yield* before(rec);
    // No outcome is recorded for the attempt: it did not fail.
    yield* saveAccount(
      next,
      Option.some(rec),
      () => retireWait(Option.some(rec), "ended"),
      yield* looksLeft(next)
    );
    // A login only this sign-in brought is the account's no longer.
    yield* releaseUnused(rec.site, rec.account, rec.login, [next.login]);
  });

export const endSignInLive = implement(
  endSignIn,
  ({ account, sign_in: attempt, site: id }) =>
    Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      yield* siteFor(id, "account");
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
      return { ended };
    })
);
