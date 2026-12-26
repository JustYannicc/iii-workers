// What becomes of a kept sign-in without a person asking: the hourly job ends one after seven
// days and checks one again once the site's description changed. And the person's own Discard.
import { Clock, Effect, Option } from "effect";
import { EvlogLogger, implement, saidOnce } from "iii-effect";

import { discard } from "./account-contracts.ts";
import { asUnavailable, routeOf, siteFor, siteOf } from "./account-of.ts";
import { checkByItself } from "./check-unconfirmed.ts";
import { NotAllowed } from "./contracts.ts";
import type { Site } from "./contracts.ts";
import { noteKept } from "./kept.ts";
import { needs } from "./marking.ts";
import { ownSession } from "./own-session.ts";
import { isManager } from "./owners.ts";
import { activeSignIn, findAccount, listAccounts } from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";
import { settings } from "./settings.ts";
import { Sessions } from "./store.ts";
import {
  dropSignIn,
  dueByItself,
  hasExpired,
  stillFits,
  usableSignIn,
} from "./unconfirmed.ts";

/**
 * An account that waited on a kept sign-in goes back to its own session where that still works,
 * else needs a new sign-in. Any other state stands. Never under the account's lock, which the
 * check of its session takes.
 */
const withoutKept = (site: Site, rec: Account) =>
  Effect.gen(function* fallBack() {
    if (rec.why !== "not_confirmed" || activeSignIn(rec)) {
      return;
    }
    const own = yield* ownSession(site, rec);
    // No answer says nothing of that session: the hourly job tries it again.
    if (!own.works && own.why !== "sign_in_unavailable") {
      yield* needs(rec, own.why, own.fix, own.status);
    }
  });

/**
 * An account that waits on a kept sign-in that is gone, as when a check dropped it while a newer
 * sign-in was open that the person then ended. Nothing when it cannot be told: the hourly job looks.
 */
export const waitsOnNothing = (site: Site, account: string) =>
  Effect.gen(function* waits() {
    const rec = yield* findAccount(site.id, account);
    const isWaiting = Option.exists(
      rec,
      (found) => found.why === "not_confirmed" && !activeSignIn(found)
    );
    return isWaiting && Option.isNone(yield* usableSignIn(site, account))
      ? rec
      : Option.none<Account>();
  }).pipe(Effect.orElseSucceed(() => Option.none<Account>()));

/** Tries such an account's own session, and says that it needs a new sign-in only where that is over. */
export const afterGone = (site: Site, rec: Account) =>
  Effect.gen(function* gone() {
    const own = yield* ownSession(site, rec);
    // No answer says nothing of that session: the hourly job tries it again.
    if (own.works || own.why === "sign_in_unavailable") {
      return;
    }
    // They did sign in once: what is gone is that sign-in.
    const why = own.why === "never_signed_in" ? "signed_out" : own.why;
    yield* needs(rec, why, own.fix, own.status);
  });

/** Has the list say what is kept now, where that may be offered: read and noted in one step. */
const noteHeld = (rec: Account, site?: Site) =>
  Effect.gen(function* noting() {
    const sessions = yield* Sessions;
    const kept = yield* sessions.readUnconfirmed(rec.site, rec.account);
    yield* noteKept(
      rec,
      kept.pipe(
        Option.filter((held) => site === undefined || stillFits(site, held))
      )
    );
  }).pipe(withSessionLock(rec.site, rec.account));

/** One account's kept sign-in, looked at by the hourly job. */
const sweepOne = (rec: Account) =>
  Effect.gen(function* one() {
    const sessions = yield* Sessions;
    const kept = yield* sessions.readUnconfirmed(rec.site, rec.account);
    const nowMs = yield* Clock.currentTimeMillis;
    if (Option.isNone(kept)) {
      // Dropped by another version of this worker, or by a run that could not note it.
      yield* noteHeld(rec);
      // Dropped by a run that ended before it could say so.
      if (rec.why === "not_confirmed") {
        yield* withoutKept(yield* siteOf(rec.site), rec);
      }
      return "none" as const;
    }
    if (hasExpired(kept.value, nowMs)) {
      yield* dropSignIn(rec.site, rec.account, kept.value.id);
      yield* withoutKept(yield* siteOf(rec.site), rec);
      return "expired" as const;
    }
    const site = yield* siteOf(rec.site);
    if (!stillFits(site, kept.value)) {
      yield* noteHeld(rec, site);
      yield* withoutKept(site, rec);
      return "none" as const;
    }
    yield* noteHeld(rec, site);
    if (!dueByItself(site, kept.value, nowMs)) {
      return "none" as const;
    }
    yield* routeOf(site, rec.account, yield* settings.get);
    const { answer } = yield* checkByItself(site, rec);
    if (answer === "no") {
      yield* withoutKept(site, rec);
    }
    return "checked" as const;
  });

/** Every kept sign-in the hourly job has something to do for. */
export const sweepUnconfirmed = Effect.gen(function* sweep() {
  const count = { checked: 0, expired: 0 };
  for (const rec of yield* listAccounts()) {
    if (activeSignIn(rec)) {
      continue;
    }
    // Said once per change for each account: the job goes on with the others.
    const did = yield* sweepOne(rec).pipe(
      saidOnce(`the kept sign-in of ${rec.site}/${rec.account}`, {
        say: "kind",
      }),
      Effect.map(Option.getOrElse(() => "none" as const))
    );
    if (did !== "none") {
      count[did] += 1;
    }
  }
  if (count.checked + count.expired > 0) {
    (yield* EvlogLogger).set({ web: { unconfirmed: count } });
  }
});

export const discardLive = implement(discard, ({ account, site: id }) =>
  Effect.gen(function* handle() {
    const log = yield* EvlogLogger;
    log.set({ web: { account, site: id } });
    const site = yield* siteFor(id, "account");
    if (!(yield* isManager)) {
      return yield* new NotAllowed({
        reason:
          "a kept sign-in is discarded only by an account manager (Connect, for the person)",
        site: id,
      });
    }
    const sessions = yield* Sessions;
    const discarded = yield* sessions.dropUnconfirmed(id, account).pipe(
      Effect.tap(() => noteKept({ account, site: id }, Option.none())),
      withSessionLock(id, account)
    );
    const rec = yield* findAccount(id, account);
    if (Option.isSome(rec)) {
      yield* withoutKept(site, rec.value);
    }
    return { discarded };
  }).pipe(
    Effect.catchTag("StoreFailed", (e) => Effect.fail(asUnavailable(id)(e)))
  )
);
