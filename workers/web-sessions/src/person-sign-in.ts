// The person signs in in a visible tab. Once they are in, noticed by itself or by their Continue,
// the site's own check connects the account. Until then the tab stays open. When the check cannot tell, the sign-in is kept beside the account's session, since the
// person may well be signed in; when there is nothing whole to keep yet, they are asked again.
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Option, Schedule } from "effect";
import { EvlogLogger, saidOnce } from "iii-effect";

import { now, turnOf } from "./account-of.ts";
import { finishSignIn } from "./accounts.ts";
import type { RenewalWindow } from "./app-check.ts";
import type { Tab } from "./browser.ts";
import type { RouteUnavailable, Site } from "./contracts.ts";
import { noteExpiry } from "./expiry.ts";
import { openTab } from "./gate.ts";
import { attemptFailed, needs } from "./marking.ts";
import { signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import { stillCurrent } from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { empty } from "./saved.ts";
import { withSessionLock } from "./session-lock.ts";
import { capture } from "./session.ts";
import { settings } from "./settings.ts";
import {
  AGAIN,
  continuing,
  earlyPress,
  firstWords,
  tooEarly,
  whatIsLeft,
} from "./sign-in-banner.ts";
import { noticing } from "./sign-in-notice.ts";
import { openSignIn } from "./sign-in-page.ts";
import { afterLastTab, waitsForPerson } from "./sign-in-ready.ts";
import { Sessions, StoreFailed } from "./store.ts";
import type { Saved } from "./store.ts";
import { checkedBy } from "./unconfirmed.ts";
import { verdictOf } from "./verdict.ts";
import type { Verdict } from "./verdict.ts";
import { readApp, wholeSession } from "./whole-session.ts";

/** What the app held before the check, unless a new key came with the yes: then that one is refused. */
const stillGood = <A>(verdict: Verdict, before: A) =>
  verdict.answer === "yes" && verdict.renewal?.took.key === true
    ? undefined
    : before;

/** Connects the account with what the tab holds; false when its page moved before it was read. */
const saveSignIn = (
  tab: Tab,
  site: Site,
  rec: Account,
  take: Parameters<typeof capture>[4],
  renewal: RenewalWindow,
  finished: SignInFinished
) =>
  Effect.gen(function* save() {
    const sessions = yield* Sessions;
    // A site whose origins sign in on their own keeps the others' sessions beside this one.
    const stored = yield* sessions.read(site.id, rec.account).pipe(onceMore);
    const base = signInBase(site, Option.getOrUndefined(stored), empty);
    const captured = yield* capture(
      tab,
      base,
      site,
      "sign-in",
      take,
      renewal
    ).pipe(
      saidOnce(`reading the new sign-in of ${site.id}/${rec.account}`, {
        say: "kind",
      })
    );
    if (Option.isNone(captured)) {
      return false;
    }
    const written = yield* finishSignIn(
      site,
      rec,
      Option.getOrElse(stored, () => empty),
      signedInHere(site, base, captured.value),
      { finished }
    ).pipe(onceMore);
    yield* noteExpiry(site, written);
    return true;
  });

/** The person's sign-in is only in the tab: a store that did not answer is asked once more. */
const onceMore = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(
    Effect.retry({
      schedule: Schedule.spaced("1 second"),
      times: 1,
      while: (failure) =>
        failure instanceof StoreFailed && failure.code === undefined,
    })
  );

/** Keeps the sign-in beside the account's session, unless a newer start owns the account now. */
const keepSignIn = (
  site: Site,
  rec: Account,
  session: Saved,
  finished: SignInFinished
) =>
  Effect.gen(function* keep() {
    if (!(yield* stillCurrent(rec))) {
      return;
    }
    const sessions = yield* Sessions;
    const stored = yield* sessions.read(site.id, rec.account);
    const at = yield* now;
    yield* sessions.writeUnconfirmed(
      site.id,
      rec.account,
      {
        checked_at: at,
        checked_by: checkedBy(site),
        id: randomUUID(),
        kept_at: at,
        origin: site.origins[0] ?? "",
        session,
      },
      { fresh: Option.isNone(stored) }
    );
    yield* needs(rec, "not_confirmed", undefined, undefined, finished);
  }).pipe(withSessionLock(site.id, rec.account));

/** Puts on the event which step ended the sign-in: our own name for it, nothing it carried. */
const failedAt = (step: string) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ web: { failed_at: step } });
  });

/** The call that started it has returned long before this ends. */
export const byPerson = (
  site: Site,
  rec: Account,
  opened: Deferred.Deferred<string, RouteUnavailable | "closed">,
  finished: SignInFinished
) => {
  const failed = (
    why: NonNullable<Account["why"]>,
    fix?: string,
    status?: number
  ) => attemptFailed(site, rec, why, fix, status, finished);
  return Effect.gen(function* person() {
    const s = yield* settings.get;
    const turn = turnOf(site, s);
    const pace = yield* Pace;
    const minutes = s.sign_in_minutes * 60_000;
    const tab = yield* openTab(site, rec.account, {
      ttlMs: minutes + 120_000,
      visible: true,
    });
    const log = yield* EvlogLogger;
    const { confirm, handoff } = yield* continuing(tab);
    const replaced = yield* waitsForPerson(
      rec,
      confirm,
      finished({
        account: rec.account,
        site: rec.site,
        state: "needs_person",
        why: "sign_in_incomplete",
      })
    );
    if (replaced === undefined) {
      log.set({ web: { replaced: true } });
      return;
    }
    yield* Deferred.succeed(opened, tab.id);
    const take = pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs);
    yield* take;
    // The sign-in page of the origin it is for, on that origin's provider where it has one.
    yield* openSignIn(tab, site);
    let words = firstWords(site, rec.account);
    const notice = noticing(tab, site);
    const pressedEarly = earlyPress(tab, site);
    // One time limit for the whole sign-in: pressing Continue again never extends it.
    const deadline = (yield* Clock.currentTimeMillis) + minutes;
    for (;;) {
      const left = deadline - (yield* Clock.currentTimeMillis);
      const end = yield* handoff(words, left).pipe(
        Effect.raceFirst(replaced),
        Effect.raceFirst(notice.next)
      );
      if (end === "replaced") {
        log.set({ web: { replaced: true } });
        return;
      }
      if (end === false && !(yield* tab.probe({}).pipe(Effect.isSuccess))) {
        return yield* failed("sign_in_incomplete");
      }
      const early = end === true ? yield* pressedEarly : "no";
      if (early === "first") {
        words = yield* tooEarly(site);
        continue;
      }
      const before = end === false ? undefined : yield* readApp(tab, site);
      const verdict = yield* verdictOf(tab, site, rec.account, turn);
      if (verdict.answer === "yes") {
        log.set({ web: { ended_by: end === "noticed" ? "itself" : "person" } });
        const saved = yield* saveSignIn(
          tab,
          site,
          rec,
          take,
          verdict.renewal,
          finished
        );
        if (saved) {
          return;
        }
        // Signed in, but the page moved before it was read: kept like one no check confirmed.
      } else if (end === false) {
        const { fix, status, why } = verdict.reason;
        return yield* failed(
          why === "signed_out" ? "sign_in_incomplete" : why,
          fix,
          status
        );
      } else {
        const toDo = yield* whatIsLeft(tab, site, verdict, take, {
          early: early === "again",
          noticed: end === "noticed",
        });
        if (toDo === "closed") {
          return yield* failed("sign_in_incomplete");
        }
        if (toDo !== undefined) {
          words = toDo;
          continue;
        }
      }
      const session = yield* wholeSession(
        tab,
        site,
        stillGood(verdict, before),
        take
      );
      if (session !== undefined) {
        return yield* keepSignIn(site, rec, session, finished).pipe(onceMore);
      }
      if (end === false) {
        return yield* failed("sign_in_unavailable");
      }
      if (!(yield* tab.probe({}).pipe(Effect.isSuccess))) {
        return yield* failed("sign_in_incomplete");
      }
      words = AGAIN;
    }
  }).pipe(
    // Refused by the gate before the tab opened: the caller hears why and puts the record back.
    // After the tab opened the sign-in has started, and fails as any other would.
    Effect.catchTag("RouteUnavailable", (refused) =>
      Deferred.fail(opened, refused).pipe(
        Effect.flatMap((first) =>
          first ? Effect.void : failed("sign_in_unavailable")
        )
      )
    ),
    // Browser and store failures can carry private details. Only the code leaves this worker.
    Effect.catchTag("StoreFailed", ({ code, operation }) =>
      failedAt(operation).pipe(
        Effect.andThen(failed(code ?? "sign_in_unavailable"))
      )
    ),
    Effect.catch(({ _tag }) =>
      failedAt(_tag).pipe(Effect.andThen(failed("sign_in_unavailable")))
    ),
    Effect.scoped,
    (signingIn) => afterLastTab(rec, signingIn),
    Effect.ensuring(Deferred.fail(opened, "closed").pipe(Effect.ignore))
  );
};
