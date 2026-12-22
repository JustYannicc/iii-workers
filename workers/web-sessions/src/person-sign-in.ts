// The person signs in in a visible tab and presses Continue. The site's own check then connects the
// account. When the check cannot tell, the sign-in is kept beside the account's session, since the
// person may well be signed in; when there is nothing whole to keep yet, they are asked again.
import { randomUUID } from "node:crypto";

import { Clock, Deferred, Effect, Option, Schedule } from "effect";
import { EvlogLogger, saidOnce } from "iii-effect";

import { now, turnOf } from "./account-of.ts";
import { finishSignIn } from "./accounts.ts";
import type { RouteUnavailable, Site } from "./contracts.ts";
import { noteExpiry } from "./expiry.ts";
import { openTab } from "./gate.ts";
import { attemptFailed, needs } from "./marking.ts";
import { firstOrigin, signedInHere, signInBase } from "./origin.ts";
import { Pace } from "./pace.ts";
import { stillCurrent } from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { empty } from "./saved.ts";
import { withSessionLock } from "./session-lock.ts";
import { capture } from "./session.ts";
import { settings } from "./settings.ts";
import { waitsForPerson } from "./sign-in-ready.ts";
import { signInPage } from "./signing.ts";
import { Sessions, StoreFailed } from "./store.ts";
import type { Saved } from "./store.ts";
import { checkedBy } from "./unconfirmed.ts";
import { verdictOf } from "./verdict.ts";
import type { Verdict } from "./verdict.ts";
import { readApp, wholeSession } from "./whole-session.ts";

const AGAIN =
  "The page wasn't ready yet. Wait until it has loaded, then press Continue.";

/** What the app held before the check, unless a new key came with the yes: then that one is refused. */
const stillGood = <A>(verdict: Verdict, before: A) =>
  verdict.answer === "yes" && verdict.renewal?.took.key === true
    ? undefined
    : before;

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
    const replaced = yield* waitsForPerson(
      rec,
      tab.confirm,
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
    yield* tab.go(signInPage(site));
    const where =
      site.origins[0] === firstOrigin(site) ? "" : ` on ${site.origins[0]}`;
    let words = `Sign in to ${site.name}${where} as the account "${rec.account}", then press Continue. If the button is gone, press Continue beside the account in Connections.`;
    // One time limit for the whole sign-in: pressing Continue again never extends it.
    const deadline = (yield* Clock.currentTimeMillis) + minutes;
    for (;;) {
      const left = deadline - (yield* Clock.currentTimeMillis);
      const confirmed =
        left > 0 &&
        (yield* tab.handoff(words, left).pipe(Effect.raceFirst(replaced)));
      if (confirmed === "replaced") {
        log.set({ web: { replaced: true } });
        return;
      }
      if (!confirmed && !(yield* tab.probe({}).pipe(Effect.isSuccess))) {
        return yield* failed("sign_in_incomplete");
      }
      const before = confirmed ? yield* readApp(tab, site) : undefined;
      const verdict = yield* verdictOf(tab, site, rec.account, turn);
      if (verdict.answer === "yes") {
        const sessions = yield* Sessions;
        // A site whose origins sign in on their own keeps the others' sessions beside this one.
        const stored = yield* sessions
          .read(site.id, rec.account)
          .pipe(onceMore);
        const base = signInBase(site, Option.getOrUndefined(stored), empty);
        const captured = yield* capture(
          tab,
          base,
          site,
          "sign-in",
          take,
          verdict.renewal
        ).pipe(
          saidOnce(`reading the new sign-in of ${site.id}/${rec.account}`, {
            say: "kind",
          })
        );
        if (Option.isSome(captured)) {
          const written = yield* finishSignIn(
            site,
            rec,
            Option.getOrElse(stored, () => empty),
            signedInHere(site, base, captured.value),
            { finished }
          ).pipe(onceMore);
          return yield* noteExpiry(site, written);
        }
        // Signed in, but the page moved before it was read: kept like one no check confirmed.
      } else if (verdict.answer === "no" || !confirmed) {
        const { fix, status, why } = verdict.reason;
        return yield* failed(
          confirmed || why !== "signed_out" ? why : "sign_in_incomplete",
          fix,
          status
        );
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
      if (!confirmed) {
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
    Effect.catchTag("StoreFailed", (failure) =>
      failed(failure.code ?? "sign_in_unavailable")
    ),
    Effect.catch(() => failed("sign_in_unavailable")),
    Effect.scoped,
    Effect.ensuring(Deferred.fail(opened, "closed").pipe(Effect.ignore))
  );
};
