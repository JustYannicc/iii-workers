// The person signs in in a visible tab. Once they are in, noticed by itself or said by their
// button, the site's own check connects the account. Until then the tab stays open. When the check
// cannot tell, the sign-in is kept beside the account's session, since the person may well be
// signed in; when there is nothing whole to keep yet, they are asked again.
import { Clock, Deferred, Effect, Option, Scope } from "effect";
import { EvlogLogger, saidOnce } from "iii-effect";

import { turnOf } from "./account-of.ts";
import { finishSignIn } from "./accounts.ts";
import type { RenewalWindow } from "./app-check.ts";
import type { Tab } from "./browser.ts";
import { captureLogin } from "./capture.ts";
import { savedOnceClosed } from "./closed-tab.ts";
import type { RouteUnavailable, Site, Why } from "./contracts.ts";
import { expiryOf, noteExpiry } from "./expiry.ts";
import { openTab } from "./gate.ts";
import { keepSignIn, onceMore } from "./keep-sign-in.ts";
import { attemptFailed } from "./marking.ts";
import { noteMissed } from "./missed.ts";
import { nameOn } from "./named.ts";
import { signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import type { Account, SignInFinished } from "./records.ts";
import { empty } from "./saved.ts";
import { settings } from "./settings.ts";
import {
  AGAIN,
  earlyPress,
  firstWords,
  isOnlyAnswered,
  tooEarly,
  whatIsLeft,
} from "./sign-in-banner.ts";
import { noticing } from "./sign-in-notice.ts";
import { openSignIn } from "./sign-in-page.ts";
import {
  afterLastTab,
  tabIsGone,
  waitOnce,
  waitsForPerson,
} from "./sign-in-ready.ts";
import { watchTab } from "./sign-in-tab.ts";
import { pressable, waitForEnd } from "./sign-in-wait.ts";
import { Sessions } from "./store.ts";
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
  take: Parameters<typeof captureLogin>[4],
  renewal: RenewalWindow,
  finished: SignInFinished
) =>
  Effect.gen(function* save() {
    const sessions = yield* Sessions;
    // A site whose origins sign in on their own keeps the others' sessions beside this one.
    const stored = yield* sessions.read(site.id, rec.account).pipe(onceMore);
    const base = signInBase(site, Option.getOrUndefined(stored), empty);
    // Kept to tell a sign-in brought later for another person from one for the same.
    const name = yield* nameOn(tab, site);
    const captured = yield* captureLogin(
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
    const { held, saved } = captured.value;
    const endsAt = held === false ? expiryOf(site, saved) : undefined;
    const written = yield* finishSignIn(
      site,
      rec,
      Option.getOrElse(stored, () => empty),
      signedInHere(
        site,
        base,
        name === undefined ? saved : { ...saved, signed_in_as: name }
      ),
      { finished, endsAt }
    ).pipe(onceMore);
    yield* noteExpiry(site, written);
    return true;
  });

/** Puts on the event which step ended the sign-in: our own name for it, nothing it carried. */
const failedAt = (step: string) =>
  Effect.gen(function* note() {
    const log = yield* EvlogLogger;
    log.set({ web: { failed_at: step } });
  });

/** The tab is closed, or still there and not to be looked at any more. */
const isGone = (how: string): how is "closed" | "interrupted" =>
  how === "closed" || how === "interrupted";

/** The call that started it has returned long before this ends. */
export const byPerson = (
  site: Site,
  rec: Account,
  opened: Deferred.Deferred<string, RouteUnavailable | "closed">,
  finished: SignInFinished
) => {
  /** Whether the last check made in the tab got no answer. */
  const lastCheck = { unanswered: false };
  const noteCheck = (verdict: Verdict) => {
    // One that was not made leaves what the check before it said.
    if (verdict.answer === "yes" || verdict.checked !== "not_made") {
      lastCheck.unanswered =
        verdict.answer === "unknown" && verdict.checked === "unanswered";
    }
  };
  /**
   * Such a Reconnect says nothing of a connected account, which stays so: a check of it is missed.
   * Never judged by the reason the sign-in ends with, which also stands for a session that was not
   * saved. Nor is one missed when the browser fails before any check: the site was asked nothing
   * about the account, whose saved session the hourly check opens in a tab of its own.
   */
  const noteUnanswered = Effect.suspend(() =>
    lastCheck.unanswered ? noteMissed(rec, "hand") : Effect.void
  );
  const failed = (
    why: NonNullable<Account["why"]>,
    fix?: string,
    status?: number
  ) =>
    Effect.andThen(
      noteUnanswered,
      attemptFailed(site, rec, why, fix, status, finished)
    );
  return Effect.gen(function* person() {
    const s = yield* settings.get;
    const turn = turnOf(site, s);
    const pace = yield* Pace;
    const minutes = s.sign_in_minutes * 60_000;
    // Normally afterLastTab waits for the close. A tab we can no longer read may refuse
    // the close too. Still ask, but let the next sign-in open its own tab at once.
    let interrupted = false;
    const scope = yield* Effect.acquireRelease(Scope.make(), (owned, exit) => {
      const close = Scope.close(owned, exit);
      return interrupted ? Effect.asVoid(Effect.forkDetach(close)) : close;
    });
    const tab = yield* openTab(site, rec.account, {
      ttlMs: minutes + 120_000,
      visible: true,
    }).pipe(Scope.provide(scope), Effect.map(watchTab));
    const log = yield* EvlogLogger;
    const { confirm, handoff } = yield* pressable(tab);
    // One time limit for the whole sign-in: pressing the button again never extends it.
    const deadline = (yield* Clock.currentTimeMillis) + minutes;
    const replaced = yield* waitsForPerson(
      rec,
      confirm,
      finished({
        account: rec.account,
        site: rec.site,
        state: "needs_person",
        why: "sign_in_incomplete",
      }),
      { tab: tab.id, until: new Date(deadline).toISOString() }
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
    const waits = waitForEnd(
      tab,
      handoff,
      Effect.raceFirst(replaced, notice.next),
      deadline
    );
    /** Where they were when it ended unfinished: nobody can ask the tab any more. */
    const noteLastPage = Effect.sync(() => {
      const page = notice.lastPage();
      if (page !== undefined) {
        log.set({ web: { last_page: page } });
      }
    });
    /** Ends it unfinished, for the reason the page they were on gives where that says more. */
    const endUnfinished = (why: Why, fix?: string, status?: number) => {
      const ended = notice.endedAs(why);
      return Effect.andThen(
        noteLastPage,
        // Another reason has words of its own.
        ended === why ? failed(why, fix, status) : failed(ended)
      );
    };
    const lost = Effect.suspend(() => {
      interrupted = true;
      return endUnfinished("sign_in_interrupted");
    });
    /** iii noticed them, and the check did not say no: never lost when the tab or the time ends. */
    let seemsIn = false;
    // They may have closed it because they were done: the site decides before anything fails.
    const closed = Effect.gen(function* afterClosing() {
      yield* tabIsGone(rec);
      const left = notice.held();
      if (left !== undefined) {
        // Asked about once more below, and what comes of that does not say whether the site answered.
        lastCheck.unanswered = false;
      }
      const settled =
        left !== undefined &&
        (yield* savedOnceClosed(
          site,
          rec,
          { ...left, seemsIn: seemsIn || left.seemsIn },
          finished
        ));
      if (settled) {
        return;
      }
      yield* endUnfinished("sign_in_incomplete");
    });
    /** The two ways it ends without the tab. */
    const gone = { closed, interrupted: lost };
    for (;;) {
      const end = yield* waitOnce(rec, waits(words));
      if (end === "replaced") {
        // Cancelled, mostly: what they were stuck on is said here or nowhere.
        yield* noteLastPage;
        log.set({ web: { replaced: true } });
        return;
      }
      if (isGone(end)) {
        return yield* gone[end];
      }
      const early = end === "pressed" ? yield* pressedEarly : "no";
      if (isOnlyAnswered(early)) {
        words = yield* tooEarly(site, early);
        continue;
      }
      const before = yield* readApp(tab, site);
      const verdict = yield* verdictOf(tab, site, rec.account, turn);
      noteCheck(verdict);
      if (verdict.answer === "yes") {
        log.set({ web: { ended_by: end === "noticed" ? "itself" : "person" } });
        const { renewal } = verdict;
        if (yield* saveSignIn(tab, site, rec, take, renewal, finished)) {
          return;
        }
        // Signed in, but the page moved before it was read: kept like one no check confirmed.
      }
      seemsIn = verdict.answer !== "no" && (seemsIn || end === "noticed");
      const toDo = yield* whatIsLeft(tab, site, verdict, take, {
        early: early === "again",
        end,
        seemsIn: seemsIn || notice.held()?.seemsIn === true,
      });
      if (toDo.next === "ask") {
        ({ words } = toDo);
        continue;
      }
      if (isGone(toDo.next)) {
        return yield* gone[toDo.next];
      }
      if (toDo.next === "fail") {
        const { fix, status, why } = toDo.reason;
        return yield* endUnfinished(why, fix, status);
      }
      const session = yield* wholeSession(
        tab,
        site,
        stillGood(verdict, before),
        take
      );
      if (session !== undefined) {
        yield* noteUnanswered;
        return yield* keepSignIn(site, rec, session, finished).pipe(onceMore);
      }
      if (end === "over") {
        yield* noteLastPage;
        return yield* failed("sign_in_unavailable");
      }
      const status = yield* tab.status;
      if (isGone(status)) {
        return yield* gone[status];
      }
      yield* notice.again;
      words = AGAIN;
    }
  }).pipe(
    // Refused by the gate before the tab opened: the caller hears why and puts the record back.
    // After the tab opened the sign-in has started, and fails as any other would, though a route
    // that went down says nothing of the site: no check of it was missed.
    Effect.catchTag("RouteUnavailable", (refused) =>
      Deferred.fail(opened, refused).pipe(
        Effect.flatMap((first) =>
          first
            ? Effect.void
            : attemptFailed(
                site,
                rec,
                "sign_in_unavailable",
                undefined,
                undefined,
                finished
              )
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
