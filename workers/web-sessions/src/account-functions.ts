// The account functions: list, sign in (from the vault, else by the person in a tab), check,
// forget, and the job that keeps every connected session alive.
import { Clock, Deferred, Effect, Exit, Option, Semaphore } from "effect";
import { constUndefined } from "effect/Function";
import {
  asUnit,
  callerName,
  EvlogLogger,
  implement,
  sayingChanges,
  sayOnChange,
} from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import {
  asUnavailable,
  routeOf,
  siteFor,
  siteOf,
  turnOf,
} from "./account-of.ts";
import { renew } from "./accounts.ts";
import { freshUntil } from "./auth.ts";
import { BrowserFailed } from "./browser.ts";
import { checkByHand, checkOnLapse } from "./check-unconfirmed.ts";
import {
  changed,
  check,
  listAccounts,
  NotAllowed,
  signIn,
  signOut,
} from "./contracts.ts";
import type { AccountState, RouteUnavailable, Site } from "./contracts.ts";
import { endsSoon, expiryOf, noteExpiry } from "./expiry.ts";
import { allKept, noteKept, shownKept } from "./kept.ts";
import { releaseLogin } from "./logins.ts";
import { shownLooks } from "./looks-again.ts";
import { attemptFailed, causeOf, needs } from "./marking.ts";
import {
  allMissed,
  countingMisses,
  dropMissed,
  isDue,
  missedPause,
  publicWithMissed,
  shownMissed,
  sinceCheck,
  sweepMissed,
} from "./missed.ts";
import type { Missed } from "./missed.ts";
import { atOrigin } from "./origin.ts";
import { checkOwn, isUnanswered, ownSession } from "./own-session.ts";
import { isManager, visibleTo } from "./owners.ts";
import { byPerson } from "./person-sign-in.ts";
import {
  accountKey,
  activeSignIn,
  newAttempt,
  findAccount,
  findSite,
  listAccounts as allAccounts,
  publicState,
  removeAccount,
} from "./records.ts";
import type { Account } from "./records.ts";
import { noteAccount } from "./registry.ts";
import { apiSignIn } from "./rules.ts";
import { withSessionLock } from "./session-lock.ts";
import { needsPerson } from "./session.ts";
import { settings } from "./settings.ts";
import type { Settings } from "./settings.ts";
import { beginSignIn, putBack } from "./sign-in-attempt.ts";
import { countSignIn } from "./sign-in-count.ts";
import { retireWait, openTabOf } from "./sign-in-ready.ts";
import { SignInResults } from "./sign-in-results.ts";
import { sweepSignedOut } from "./signed-out-tries.ts";
import { Sessions } from "./store.ts";
import { forgetTokens } from "./tokens.ts";
import { sweepUnconfirmed } from "./unconfirmed-functions.ts";
import { hasExpired, saysKept, usableSignIn } from "./unconfirmed.ts";

/** The event others observe; calling it is how web-sessions announces a change. */
export const changedLive = implement(changed, ({ site }) =>
  Effect.gen(function* announce() {
    // Only this worker announces its accounts: anyone else would fake an account's state.
    const caller = yield* callerName;
    return caller === manifest.name
      ? {}
      : yield* new NotAllowed({
          reason: "only web-sessions announces its accounts",
          site,
        });
  })
);

export const listAccountsLive = implement(
  listAccounts,
  ({ site, include_active: includeActive }) =>
    Effect.gen(function* handle() {
      const visible = yield* visibleTo;
      const accounts = yield* allAccounts(site).pipe(Effect.orDie);
      const sites = [
        ...new Set([
          ...accounts.map((a) => a.site),
          ...(site === undefined ? [] : [site]),
        ]),
      ];
      const shown = new Set<string>();
      const described = new Map<string, Site>();
      for (const id of sites) {
        if (yield* visible(id)) {
          shown.add(id);
          // Where each site can be signed in, so a manager can offer each origin.
          const found = yield* findSite(id).pipe(
            Effect.orElseSucceed(() => Option.none<Site>())
          );
          if (Option.isSome(found)) {
            described.set(id, found.value);
          }
        }
      }
      const recent = (yield* isManager)
        ? yield* (yield* SignInResults).byAccount(accounts)
        : undefined;
      // Read whole or not at all: a list without them would say their checks are fine again.
      const missed = yield* allMissed.pipe(Effect.orDie);
      const kept = yield* allKept.pipe(Effect.orDie);
      const nowMs = yield* Clock.currentTimeMillis;
      /** One past its seven days waits for the hourly job to delete it, and is offered no more. */
      const offered = (key: string) => {
        const held = kept.get(key);
        return held === undefined || hasExpired({ kept_at: held.since }, nowMs)
          ? undefined
          : held;
      };
      const s = yield* settings.get;
      return {
        accounts: accounts
          .filter((a) => shown.has(a.site))
          .map((a) => {
            const key = accountKey(a.site, a.account);
            const results = recent?.get(key);
            const state = {
              ...publicState(a),
              ...shownMissed(a, missed.get(key)),
              ...shownLooks(a, described.get(a.site), missed.get(key), s),
              ...shownKept(offered(key)),
            };
            const listed =
              results === undefined ? state : { ...state, sign_ins: results };
            if (recent === undefined || includeActive !== true) {
              return listed;
            }
            const active = activeSignIn(a);
            const named = {
              ...listed,
              active_sign_in: active ? (a.attempt ?? null) : null,
            };
            const open = active ? openTabOf(a) : undefined;
            return open === undefined
              ? named
              : { ...named, active_tab: open.tab, active_until: open.until };
          }),
        sites: [...described.values()].map(originsOf),
      };
    })
);

type SiteOrigins = NonNullable<
  (typeof listAccounts.output.Type)["sites"]
>[number];

/** A site's origins as a manager reads them: where it lives and which signs in where. */
const originsOf = (site: Site): SiteOrigins =>
  site.sign_in_at === undefined
    ? { origins: site.origins, site: site.id }
    : { origins: site.origins, sign_in_at: site.sign_in_at, site: site.id };

/**
 * An account that needs its person, once its kept sign-in was checked without a yes: its own session
 * can still work, since one check that met a captcha is no sign-out.
 */
const afterKept = (registered: Site, rec: Account, answer: "no" | "unknown") =>
  Effect.gen(function* after() {
    const own = yield* ownSession(registered, rec);
    if (own.works) {
      return { until: expiryOf(own.site, own.saved) };
    }
    const isKept =
      answer === "unknown" &&
      Option.isSome(yield* usableSignIn(registered, rec.account));
    if (isKept) {
      yield* needs(rec, "not_confirmed");
    } else if (answer === "unknown" && rec.why !== "not_confirmed") {
      // Discarded meanwhile: the account says already how it stands without it.
      return "needs_person" as const;
    } else if (isUnanswered(own)) {
      // It stands as it did: the hourly job tries one that waits on a kept sign-in again.
      return "needs_person" as const;
    } else if (own.why === "never_signed_in") {
      yield* needs(rec, "signed_out");
    } else {
      yield* needs(rec, own.why, own.fix, own.status);
    }
    return "needs_person" as const;
  });

/** Opens the account and asks the site whether it is signed in; renews from the vault if not. */
const checkOne = (registered: Site, rec: Account) =>
  Effect.gen(function* one() {
    const own = yield* checkOwn(registered, rec);
    if (own.works) {
      return { until: expiryOf(own.site, own.saved) };
    }
    // The account's own session is over. A kept sign-in gets its chance before anyone is told.
    const kept = yield* checkOnLapse(registered, rec);
    if (kept.answer === "yes") {
      return { until: expiryOf(kept.site, kept.saved) };
    }
    if (rec.login !== undefined) {
      const turn = turnOf(registered, yield* settings.get);
      const renewed = yield* renew(own.site, rec, turn);
      return { until: expiryOf(own.site, renewed) };
    }
    return yield* needsPerson(registered, rec.account, own.why);
  }).pipe(
    Effect.catchTag("NeedsPerson", (failure) =>
      saysKept(registered, rec.account, failure.why).pipe(
        Effect.flatMap((kept) =>
          kept
            ? needs(rec, "not_confirmed")
            : needs(rec, failure.why, failure.fix, failure.check_status)
        ),
        Effect.as("needs_person" as const)
      )
    )
  );

/** What the answer of a check calls it. */
const KEPT_CHECK = {
  no: "dropped",
  running: "running",
  unknown: "unclear",
  yes: "confirmed",
} as const;

/** A check somebody asked for: of the kept sign-in where that is what they mean, else the account's. */
const checkAsked = (site: Site, rec: Account, keptToo: boolean) =>
  Effect.gen(function* asked() {
    const again =
      keptToo || rec.why === "not_confirmed"
        ? yield* checkByHand(site, rec)
        : { answer: "none" as const };
    if (again.answer === "none") {
      const checked = yield* checkOne(site, rec).pipe(
        countingMisses(rec, "hand")
      );
      return { checked };
    }
    const kept_check = KEPT_CHECK[again.answer];
    if (again.answer === "yes") {
      const until = expiryOf(again.site, again.saved);
      return { checked: { until }, kept_check };
    }
    // The check that runs says what becomes of the account.
    const nothing = { checked: "needs_person" as const, kept_check };
    if (again.answer === "running") {
      return nothing;
    }
    // As it stands now: its own session can have ended while the kept sign-in was checked. One that
    // works goes on with it, and nothing was asked of the site about that one.
    const now = Option.getOrUndefined(
      yield* findAccount(rec.site, rec.account)
    );
    if (now?.state !== "needs_person" || activeSignIn(now)) {
      return nothing;
    }
    const checked = yield* afterKept(site, now, again.answer).pipe(
      countingMisses(now, "hand")
    );
    return { checked, kept_check };
  });

export const checkLive = implement(check, ({ account, kept, site: id }) =>
  Effect.gen(function* handle() {
    const log = yield* EvlogLogger;
    log.set({ web: { account, site: id } });
    const site = yield* siteFor(id, "account");
    const s = yield* settings.get;
    yield* routeOf(site, account, s);
    const rec = yield* findAccount(id, account);
    // A name nobody signed in is answered, not recorded: a typo must not become an account.
    if (Option.isNone(rec)) {
      return {
        account,
        site: id,
        state: "needs_person" as const,
        why: "never_signed_in" as const,
      };
    }
    const base: Account = rec.value;
    if (activeSignIn(base)) {
      return yield* publicWithMissed(base);
    }
    const { checked, ...said } = yield* checkAsked(site, base, kept === true);
    log.set({ web: said });
    if (checked !== "needs_person" && checked.until !== undefined) {
      log.set({ web: { fresh_until: checked.until } });
    }
    const after = yield* findAccount(id, account);
    const sessions = yield* Sessions;
    const saved = yield* sessions.read(id, account);
    const until = saved.pipe(
      Option.flatMap((session) =>
        Option.fromUndefinedOr(expiryOf(site, session))
      )
    );
    const state = yield* Option.match(after, {
      onNone: () =>
        Effect.succeed<AccountState>({
          account,
          site: id,
          state: "needs_person",
          why: "never_signed_in",
        }),
      onSome: publicWithMissed,
    });
    return Option.match(until, {
      onNone: () => ({ ...state, ...said }),
      onSome: (fresh_until) => ({ ...state, ...said, fresh_until }),
    });
  }).pipe(
    Effect.catchTags({
      BrowserFailed: (e) => Effect.fail(asUnavailable(id)(e)),
      StoreFailed: (e) => Effect.fail(asUnavailable(id)(e)),
    })
  )
);

export const signInLive = implement(
  signIn,
  ({ account, again, login, opening_id: opening, origin, site: id }) => {
    const { attempt, finished } = newAttempt();
    let handed = false;
    return Effect.gen(function* handle() {
      const log = yield* EvlogLogger;
      log.set({ web: { account, site: id, vault: login !== undefined } });
      // Signed in for the origin it names, one of the site's, or for its first.
      const site = yield* atOrigin(yield* siteFor(id, "account"), origin);
      const s = yield* settings.get;
      yield* routeOf(site, account, s);
      // Only Connect, acting for the person on its page, names where a login is kept.
      if (login !== undefined && !(yield* isManager)) {
        return yield* new NotAllowed({
          reason:
            "a login is given only by an account manager (Connect, for the person); sign in without one and the person finishes in iii's Browser app",
          site: id,
        });
      }
      const { before, rec } = yield* beginSignIn(
        site,
        account,
        again,
        login,
        attempt,
        (yield* callerName) === "connect" ? opening : undefined
      );
      const undo = (refused: RouteUnavailable) =>
        putBack(rec, before, login).pipe(Effect.andThen(Effect.fail(refused)));
      if (rec.login !== undefined) {
        const fromVault = yield* renew(site, rec, turnOf(site, s)).pipe(
          // Keep the error for the caller. Only the current attempt may change the row.
          Effect.tapError((failure) => {
            if (
              failure._tag === "NeedsPerson" ||
              failure._tag === "RouteUnavailable"
            ) {
              return Effect.void;
            }
            const reason =
              failure._tag === "StoreFailed" ? failure.code : undefined;
            return attemptFailed(site, rec, reason ?? "sign_in_unavailable");
          }),
          Effect.tap((saved) => noteExpiry(site, saved)),
          Effect.as(true),
          Effect.catchTag("NeedsPerson", (f) => {
            log.set({ web: { vault_failed: f.why } });
            return Effect.succeed(false);
          }),
          Effect.catchTag("RouteUnavailable", undo)
        );
        if (fromVault) {
          return {
            how: "Signed in from the vault.",
            state: "connected" as const,
          };
        }
      }
      const opened = yield* Deferred.make<
        string,
        RouteUnavailable | "closed"
      >();
      // The keeper can identify an interrupted tab after a restart by this same id.
      const recordResult = (yield* SignInResults).finish(attempt);
      handed = true;
      // Its own wide event: this call's is emitted when it answers, long before the person
      // finishes, and evlog drops whatever is set on an emitted event.
      yield* Effect.forkDetach(
        byPerson(site, rec, opened, recordResult).pipe(
          Effect.ensuring(finished),
          asUnit(`${signIn.id}#person`, { web: { account, site: id } })
        )
      );
      const tab = yield* Deferred.await(opened).pipe(
        Effect.mapError((why) =>
          why === "closed"
            ? asUnavailable(id)(
                new BrowserFailed({ reason: "the sign-in tab did not open" })
              )
            : why
        ),
        Effect.catchTag("RouteUnavailable", undo)
      );
      // The wait starts as the tab opens: until then the person can finish in it.
      const until =
        (yield* Clock.currentTimeMillis) + s.sign_in_minutes * 60_000;
      return {
        expires_at: new Date(until).toISOString(),
        sign_in_id: attempt,
        how: `Open iii's Browser app and sign in to ${site.name} in the private tab. The tab closes by itself once they are in; if it does not, press “I'm signed in” beside the account in Connections. The tab waits for up to ${s.sign_in_minutes} ${s.sign_in_minutes === 1 ? "minute" : "minutes"}.`,
        state: "signing_in" as const,
        tab,
      };
    }).pipe(
      Effect.catchTags({
        BrowserFailed: (e) => Effect.fail(asUnavailable(id)(e)),
        StoreFailed: (e) => Effect.fail(asUnavailable(id)(e)),
      }),
      // Once the person's tab is forked it owns the attempt, even if this call is interrupted.
      Effect.onExit((exit) =>
        handed || (Exit.isSuccess(exit) && exit.value.state === "signing_in")
          ? Effect.void
          : finished
      )
    );
  }
);

export const forgetLive = implement(signOut, ({ account, site }) =>
  Effect.gen(function* handle() {
    yield* siteFor(site, "account");
    yield* noteAccount(site, account, false).pipe(Effect.ignore);
    const sessions = yield* Sessions;
    forgetTokens(site, account);
    // The login it signed in with may sign in another account once this one is gone.
    const before = yield* findAccount(site, account).pipe(
      Effect.orElseSucceed(() => Option.none<Account>())
    );
    yield* retireWait(before, "forgotten");
    if (Option.isSome(before) && before.value.login !== undefined) {
      yield* releaseLogin(site, account, before.value.login);
    }
    countSignIn(site, account);
    const had = yield* sessions
      .remove(site, account)
      .pipe(Effect.orElseSucceed(() => false));
    const rec = yield* removeAccount(site, account).pipe(
      Effect.orElseSucceed(() => false)
    );
    yield* dropMissed(site, account).pipe(Effect.ignore);
    yield* noteKept({ account, site }, Option.none(), true);
    yield* (yield* SignInResults).forget(accountKey(site, account));
    return { forgotten: had || rec };
  }).pipe(withSessionLock(site, account))
);

/** Whether the hourly job checks it now: by its last check, or after missed ones by their pause. */
const isCheckDue = (
  rec: Account,
  kept: Missed | undefined,
  s: Settings,
  nowMs: number,
  ending: Ending | undefined
) => {
  if (rec.state !== "connected" || activeSignIn(rec)) {
    return false;
  }
  const missed = sinceCheck(kept, rec);
  if (missed !== undefined) {
    // The pause after a miss could outlast the time left. Once that is over, nothing hurries.
    const hurries = ending !== undefined && ending.endsMs > nowMs;
    return hurries || isDue(missed, missedPause(missed.count, s), nowMs);
  }
  return (
    ending !== undefined ||
    rec.checked_at === undefined ||
    nowMs - Date.parse(rec.checked_at) > s.keep_alive_hours * 3_600_000
  );
};

/** The time in which a site renews a connected account's credential before its end, once it began. */
interface Ending {
  readonly endsMs: number;
  readonly fromMs: number;
}

const endingOf = (rec: Account, nowMs: number) =>
  Effect.gen(function* ending() {
    const site = yield* siteOf(rec.site);
    // Only such a site's sessions are read for it.
    const minutes = apiSignIn(site)?.renew_before_end_minutes;
    if (minutes === undefined || rec.state !== "connected") {
      return;
    }
    const saved = yield* (yield* Sessions).read(rec.site, rec.account);
    const endsMs = Option.isSome(saved)
      ? freshUntil(site, saved.value)
      : undefined;
    return endsMs !== undefined && endsSoon(site, endsMs, nowMs)
      ? ({ endsMs, fromMs: endsMs - minutes * 60_000 } satisfies Ending)
      : undefined;
    // Swallowed on purpose: a session that cannot be read is checked at its usual time, which says why.
  }).pipe(Effect.orElseSucceed(constUndefined));

/**
 * Checks each account in turn, and says on the event how it went. An account set to a route that is
 * not available is never opened: it is skipped, as every call for it would be refused, so the site
 * never sees it from the engine's own network.
 */
const checkEach = (
  due: readonly Account[],
  s: Settings,
  by: "hand" | "itself" = "itself"
) =>
  Effect.gen(function* each() {
    const expiries: { site: string; account: string; fresh_until: string }[] =
      [];
    let lapsed = 0;
    let unroutable = 0;
    let unavailable = 0;
    for (const rec of due) {
      const site = yield* siteOf(rec.site).pipe(Effect.option);
      if (Option.isNone(site)) {
        continue;
      }
      // A route that does not answer is said once per change; the sweep counts the account as unroutable.
      const routed = yield* routeOf(site.value, rec.account, s).pipe(
        sayingChanges(`the route of ${rec.site}/${rec.account}`),
        Effect.as(true),
        Effect.catchTag("RouteUnavailable", () => Effect.succeed(false))
      );
      if (!routed) {
        unroutable += 1;
        continue;
      }
      // Refused by the gate: the route was changed after the check above, before a tab or after one.
      const state = yield* checkOne(site.value, rec).pipe(
        countingMisses(rec, by),
        Effect.catchTag("RouteUnavailable", () =>
          Effect.succeed("unroutable" as const)
        ),
        // Said once per change for each account, never swallowed: the keep-alive runs every hour.
        Effect.catch((error) =>
          sayOnChange(
            `checking ${rec.site}/${rec.account}`,
            causeOf(error)
          ).pipe(Effect.as("unavailable" as const))
        )
      );
      if (
        state !== "unavailable" &&
        state !== "unroutable" &&
        state !== "needs_person" &&
        state.until !== undefined
      ) {
        expiries.push({
          site: rec.site,
          account: rec.account,
          fresh_until: state.until,
        });
      }
      if (state !== "unavailable") {
        yield* sayOnChange(`checking ${rec.site}/${rec.account}`, undefined);
      }
      if (state === "unroutable") {
        unroutable += 1;
      }
      if (state === "unavailable") {
        unavailable += 1;
      }
      if (state === "needs_person") {
        lapsed += 1;
      }
    }
    if (expiries.length > 0) {
      (yield* EvlogLogger).set({ web: { fresh_until_by_account: expiries } });
    }
    return {
      checked: due.length - unroutable,
      needs_person: lapsed,
      unavailable,
      unroutable,
    };
  });

/**
 * Each connected account whose last check is older than keep_alive_hours, opened and checked, and
 * one whose credential ends soon on a site that renews it before its end. One
 * whose check could not finish is checked again after a pause that grows with each such check.
 */
export const sweepDue = Effect.gen(function* sweep() {
  const log = yield* EvlogLogger;
  const s = yield* settings.get;
  const nowMs = yield* Clock.currentTimeMillis;
  const missed = yield* allMissed;
  const due: Account[] = [];
  for (const rec of yield* allAccounts()) {
    const kept = missed.get(accountKey(rec.site, rec.account));
    if (isCheckDue(rec, kept, s, nowMs, yield* endingOf(rec, nowMs))) {
      due.push(rec);
    }
  }
  const counts = yield* checkEach(due, s);
  yield* sweepUnconfirmed;
  yield* sweepSignedOut;
  yield* sweepMissed(yield* allAccounts());
  log.set({ web: counts });
  return { checked: counts.checked, unroutable: counts.unroutable };
});

/** A site can ask for a day; one that is down is still visited every ten minutes only near the end. */
const OWED_MS = 2 * 3_600_000;

/**
 * Whether a renewal before the end is still owed: no check has finished since its time began. One
 * that finished without a new credential is the site's answer, and is left to the hourly job.
 */
const isRenewalOwed = (
  rec: Account,
  kept: Missed | undefined,
  ending: Ending | undefined,
  nowMs: number
) =>
  ending !== undefined &&
  ending.endsMs > nowMs &&
  ending.endsMs - nowMs <= OWED_MS &&
  !activeSignIn(rec) &&
  (sinceCheck(kept, rec) !== undefined ||
    rec.checked_at === undefined ||
    Date.parse(rec.checked_at) < ending.fromMs);

/**
 * The accounts whose renewal before the end is owed, checked again without waiting for the hour: a
 * browser or a route that is busy for a while must not cost a sign-in that ends today.
 */
export const sweepEnding = Effect.gen(function* sweep() {
  const nowMs = yield* Clock.currentTimeMillis;
  const missed = yield* allMissed;
  const due: Account[] = [];
  for (const rec of yield* allAccounts()) {
    const kept = missed.get(accountKey(rec.site, rec.account));
    if (isRenewalOwed(rec, kept, yield* endingOf(rec, nowMs), nowMs)) {
      due.push(rec);
    }
  }
  // As a check by hand: many of these must not lengthen the hourly job's pause.
  const counts = yield* checkEach(due, yield* settings.get, "hand");
  (yield* EvlogLogger).set({ web: counts });
  return { checked: counts.checked, unroutable: counts.unroutable };
});

/** One of the two jobs at a time: two checks of one account can undo what the other noted of it. */
const oneJob = Semaphore.makeUnsafe(1);

/** The hourly job's id: a schedule, not a contract. */
export const KEEP_ALIVE = "web-sessions::keep-alive";

export const keepAlive = schedule(
  {
    cron: "17 * * * *",
    description:
      "Checks every connected web account whose last check is older than keep_alive_hours, or whose sign-in ends soon on a site that renews it before its end, renewing its session or marking it needs_person; checks one again after a growing pause where a check could not finish; looks again at an account its site may have called signed out wrongly; and ends or checks again the sign-ins kept as not confirmed; an account whose route is not available is never opened.",
    id: KEEP_ALIVE,
  },
  () => sweepDue.pipe(Semaphore.withPermit(oneJob), Effect.asVoid, Effect.orDie)
);

/** The id of the job between the hours, for renewals that are owed. */
export const RENEW_ENDING = "web-sessions::renew-ending";

export const renewEnding = schedule(
  {
    // Never in the minute of the hourly job, which looks at these accounts too.
    cron: "7,27,37,47,57 * * * *",
    description:
      "Checks a connected web account again whose sign-in ends soon, on a site that renews it before its end, while no check has finished since that time began: the browser or the account's route was busy or away. Opens nothing for any other account.",
    id: RENEW_ENDING,
  },
  () =>
    // Nothing while the hourly job runs, which looks at these accounts too.
    sweepEnding.pipe(
      Semaphore.withPermitsIfAvailable(oneJob, 1),
      Effect.asVoid,
      Effect.orDie
    )
);
