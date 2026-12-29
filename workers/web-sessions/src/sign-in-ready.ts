// Before and during a sign-in by the person, for an account manager's page (Connect's row): whether
// a sign-in can start now, and pressing Continue on the tab that waits for it.
//
// A sign-in can start when the site is described to web-sessions, the route it needs (if any) is
// the account's, and the browser answers with a Chromium to run. Each "no" carries its reason in
// words, so a row says what is missing instead of offering a sign-in that fails.
import { Deferred, Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { canSignIn, continueSignIn } from "./account-contracts.ts";
import { siteFor } from "./account-of.ts";
import { broughtHosts } from "./brought-cookies.ts";
import { broughtLine } from "./brought-line.ts";
import type { BrowserFailed } from "./browser.ts";
import type { UnknownSite } from "./contracts.ts";
import { browserAnswers, tabRoute } from "./gate.ts";
import { atOrigin } from "./origin.ts";
import { isManager } from "./owners.ts";
import { activeSignIn, findAccount, stillCurrent } from "./records.ts";
import type { Account } from "./records.ts";
import { withSessionLock } from "./session-lock.ts";

/** The tab a person signs in in, and when it stops waiting for them. */
export interface OpenTab {
  readonly tab: string;
  readonly until: string;
}

/**
 * Whether the tab waits for its person, is being ended by a manager, or is past the wait: what it
 * holds is asked about and may be saved. Ending is decided before the sign-in goes on.
 */
interface Phase {
  now: "checking" | "ending" | "waiting";
  decided?: Deferred.Deferred<"decided">;
}

// A tab may open after a later call has already started or even finished.
// Look up Continue by the persisted attempt, never by tab opening order.
interface Wait {
  readonly open?: OpenTab | undefined;
  readonly phase: Phase;
  readonly onReplace: Effect.Effect<void>;
  readonly confirm: Effect.Effect<boolean, BrowserFailed>;
  readonly replaced: Deferred.Deferred<"replaced">;
}
const waiting = new Map<string, Wait>();

/** The tab an account's sign-in waits in, once it is open. */
export const openTabOf = ({ attempt }: Account) =>
  attempt === undefined ? undefined : waiting.get(attempt)?.open;

/** The tab is gone, while the site is still asked whether the sign-in worked. */
export const tabIsGone = ({ attempt }: Account) =>
  Effect.sync(() => {
    const wait = attempt === undefined ? undefined : waiting.get(attempt);
    if (attempt !== undefined && wait !== undefined) {
      waiting.set(attempt, { ...wait, open: undefined });
    }
  });

/** The person's sign-in each account has now, until its tab is closed. */
const tabs = new Map<string, Deferred.Deferred<"closed">>();

/**
 * Runs a person's sign-in once the one it replaces has closed its tab. iii's browser shuts down
 * with its last tab, and refuses a tab opened at that moment.
 */
export const afterLastTab = <A, E, R>(
  { account, site }: Account,
  self: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* afterLast() {
    const key = `${site}/${account}`;
    const last = tabs.get(key);
    const mine = yield* Deferred.make<"closed">();
    tabs.set(key, mine);
    const closed = Effect.suspend(() => {
      if (tabs.get(key) === mine) {
        tabs.delete(key);
      }
      return Deferred.succeed(mine, "closed");
    });
    return yield* (
      last === undefined
        ? Effect.void
        : Deferred.await(last).pipe(Effect.timeoutOption("3 seconds"))
    ).pipe(Effect.andThen(self), Effect.ensuring(closed));
  });

/** Called under the account lock after replacing or removing the record. */
export const retireWait = (
  before: Option.Option<Account>,
  reason: "ended" | "forgotten" | "replaced"
) =>
  Effect.gen(function* retire() {
    const attempt = Option.getOrUndefined(before)?.attempt;
    if (attempt !== undefined) {
      const old = waiting.get(attempt);
      if (old !== undefined) {
        waiting.delete(attempt);
        if (reason === "replaced") {
          yield* old.onReplace;
        }
        yield* Deferred.succeed(old.replaced, "replaced");
      }
    }
  });

const phaseOf = ({ attempt }: Account) =>
  attempt === undefined ? undefined : waiting.get(attempt)?.phase;

/**
 * Whether a sign-in whose wait is over goes on to its check. Not once it was replaced, forgotten or
 * ended, though its person was noticed in the same moment. From here on a manager cannot end it.
 */
const goesOn = (rec: Account) =>
  Effect.gen(function* going() {
    let phase = phaseOf(rec);
    // One that failed can be followed by another before this goes on.
    while (phase?.now === "ending" && phase.decided !== undefined) {
      yield* Deferred.await(phase.decided);
      phase = phaseOf(rec);
    }
    if (phase === undefined) {
      return false;
    }
    phase.now = "checking";
    return true;
  });

/** How one wait for the person ends, "replaced" too when a manager ended the sign-in meanwhile. */
export const waitOnce = <A, E, R>(rec: Account, wait: Effect.Effect<A, E, R>) =>
  Effect.gen(function* once() {
    const phase = phaseOf(rec);
    // The check before this wait did not end the sign-in: a manager may end it again.
    if (phase?.now === "checking") {
      phase.now = "waiting";
    }
    const end = yield* wait;
    return (yield* goesOn(rec)) ? end : ("replaced" as const);
  });

/**
 * Ends the wait of `rec`'s sign-in with `putBack`, which saves the account and retires the wait.
 * False, with nothing done, unless its tab waits for the person now. When the account cannot be
 * saved the sign-in goes on. Called under the account's lock.
 */
export const endWait = <E, R>(
  rec: Account,
  putBack: Effect.Effect<void, E, R>
) =>
  Effect.suspend((): Effect.Effect<boolean, E, R> => {
    const phase = phaseOf(rec);
    if (phase?.now !== "waiting") {
      return Effect.succeed(false);
    }
    const decided = Deferred.makeUnsafe<"decided">();
    phase.now = "ending";
    phase.decided = decided;
    return putBack.pipe(
      Effect.as(true),
      Effect.ensuring(
        Effect.suspend(() => {
          phase.now = "waiting";
          return Deferred.succeed(decided, "decided");
        })
      )
    );
  });

export const waitsForPerson = (
  rec: Account,
  confirm: Effect.Effect<boolean, BrowserFailed>,
  onReplace: Effect.Effect<void> = Effect.void,
  open?: OpenTab
) =>
  Effect.acquireRelease(
    Effect.gen(function* register() {
      if (rec.attempt === undefined || !(yield* stillCurrent(rec))) {
        return;
      }
      const replaced = yield* Deferred.make<"replaced">();
      waiting.set(rec.attempt, {
        confirm,
        onReplace,
        open,
        phase: { now: "waiting" },
        replaced,
      });
      return Deferred.await(replaced);
    }).pipe(withSessionLock(rec.site, rec.account)),
    () =>
      Effect.sync(() => {
        if (
          rec.attempt !== undefined &&
          waiting.get(rec.attempt)?.confirm === confirm
        ) {
          waiting.delete(rec.attempt);
        }
      })
  );

export const canSignInLive = implement(
  canSignIn,
  ({ account, origin, site: id }) =>
    Effect.gen(function* ready() {
      const log = yield* EvlogLogger;
      log.set({ web: { site: id } });
      const site = yield* siteFor(id, "account").pipe(
        Effect.map(Option.some),
        Effect.catchTag("UnknownSite", (unknown: UnknownSite) =>
          // Only an account manager learns that a site is unknown: anyone else is refused, as for
          // every call on a site it does not own.
          isManager.pipe(
            Effect.flatMap((manager) =>
              manager ? Effect.succeed(Option.none()) : Effect.fail(unknown)
            )
          )
        )
      );
      if (Option.isNone(site)) {
        log.set({ web: { ready: "unknown_site" } });
        return {
          ready: false,
          reason: `${id} is not described to web-sessions yet: the worker that serves it has not registered it`,
          why: "unknown_site" as const,
        };
      }
      // An origin the site does not list is refused, as the sign-in itself would refuse it.
      yield* atOrigin(site.value, origin);
      // The route as a tab takes it: refused too when the browser here takes no proxy per tab.
      const routed = yield* tabRoute(site.value, account ?? "").pipe(
        Effect.as(undefined),
        Effect.catchTag("RouteUnavailable", (refused) =>
          Effect.succeed(refused)
        )
      );
      if (routed !== undefined) {
        const state = routed.state ?? "down";
        log.set({ web: { ready: "route_unavailable", route_state: state } });
        const answer = {
          ready: false,
          reason: routed.message,
          route_state: state,
          why: "route_unavailable" as const,
        };
        return routed.egress === undefined
          ? answer
          : { ...answer, route: routed.egress };
      }
      if (!(yield* browserAnswers)) {
        log.set({ web: { ready: "browser_unavailable" } });
        return {
          ready: false,
          reason:
            "iii's browser does not answer, or has no Chromium to run: the sign-in tab cannot open",
          why: "browser_unavailable" as const,
        };
      }
      log.set({ web: { ready: "ready" } });
      const brings = broughtHosts(site.value);
      if (brings.length === 0) {
        return { ready: true };
      }
      const line = broughtLine(site.value);
      return line === undefined
        ? { brings, ready: true }
        : { brings, brings_line: line, ready: true };
    })
);

export const continueSignInLive = implement(
  continueSignIn,
  ({ account, site: id }) =>
    Effect.gen(function* pressContinue() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id } });
      yield* siteFor(id, "account");
      const answer = yield* Effect.gen(function* press() {
        const rec = yield* findAccount(id, account);
        const attempt = Option.getOrUndefined(rec)?.attempt;
        const tab = attempt === undefined ? undefined : waiting.get(attempt);
        const continued =
          tab !== undefined &&
          (yield* tab.confirm.pipe(Effect.orElseSucceed(() => false)));
        // Pressed already, or not open yet: the sign-in goes on without this press.
        return !continued && Option.exists(rec, activeSignIn)
          ? { checking: true, continued }
          : { continued };
      }).pipe(withSessionLock(id, account));
      log.set({ web: answer });
      return answer;
    })
);
