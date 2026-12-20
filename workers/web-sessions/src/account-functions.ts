// The account functions: list, sign in (from the vault, else by the person in a tab), check,
// forget, and the job that keeps every connected session alive.
import { Clock, Deferred, Effect, Option } from "effect";
import { EvlogLogger, implement, sayOnChange, sayingChanges } from "iii-effect";
import { schedule } from "iii-effect-adapters/schedule";

import manifest from "../package.json" with { type: "json" };
import {
  asUnavailable,
  markConnected,
  now,
  routeOf,
  siteFor,
  siteOf,
  turnOf,
} from "./account-of.ts";
import { asAccount, renew, saveSignIn } from "./accounts.ts";
import { freshUntil } from "./auth.ts";
import { BrowserFailed } from "./browser.ts";
import {
  changed,
  check,
  listAccounts,
  NotAllowed,
  signIn,
  signOut,
} from "./contracts.ts";
import type {
  AccountState,
  Login,
  RouteUnavailable,
  Site,
} from "./contracts.ts";
import { openTab } from "./gate.ts";
import { loginAllowed, releaseLogin } from "./logins.ts";
import {
  atOrigin,
  atSignedIn,
  firstOrigin,
  signedInHere,
  signInBase,
} from "./origin.ts";
import { callerName, isManager, visibleTo } from "./owners.ts";
import { Pace } from "./pace.ts";
import {
  accountKey,
  announceAccount,
  findAccount,
  findSite,
  listAccounts as allAccounts,
  publicState,
  removeAccount,
  saveAccount,
  withoutReason,
} from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { noteAccount } from "./registry.ts";
import { empty } from "./saved.ts";
import { capture, checkStatus, FIX } from "./session.ts";
import { settings } from "./settings.ts";
import { waitsForPerson } from "./sign-in-ready.ts";
import { SignInResults } from "./sign-in-results.ts";
import { isSignedIn, signInPage } from "./signing.ts";
import { Sessions } from "./store.ts";
import { forgetTokens } from "./tokens.ts";

/** What a failure says, without anything it carries beyond its tag and message. */
const causeOf = (failure: {
  readonly _tag?: string;
  readonly message?: string;
}) => `${failure._tag ?? "failure"}: ${failure.message ?? ""}`.trim();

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

export const listAccountsLive = implement(listAccounts, ({ site }) =>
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
    const described: SiteOrigins[] = [];
    for (const id of sites) {
      if (yield* visible(id)) {
        shown.add(id);
        // Where each site can be signed in, so a manager can offer each origin.
        const found = yield* findSite(id).pipe(
          Effect.orElseSucceed(() => Option.none<Site>())
        );
        if (Option.isSome(found)) {
          described.push(originsOf(found.value));
        }
      }
    }
    const recent = (yield* isManager)
      ? yield* (yield* SignInResults).byAccount
      : undefined;
    return {
      accounts: accounts
        .filter((a) => shown.has(a.site))
        .map((a) => {
          const results = recent?.get(accountKey(a.site, a.account));
          return results === undefined
            ? publicState(a)
            : { ...publicState(a), sign_ins: results };
        }),
      sites: described,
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

const needs = (
  rec: Account,
  why: NonNullable<Account["why"]>,
  fix: string = FIX[why],
  status?: number,
  finished?: SignInFinished
) =>
  now.pipe(
    Effect.flatMap((checked_at) =>
      saveAccount(
        {
          ...withoutReason(rec),
          checked_at,
          fix,
          state: "needs_person",
          why,
          ...checkStatus(status),
        },
        undefined,
        finished
      )
    ),
    // The mark is told, not kept, when it cannot be saved: said once per change, never dropped.
    Effect.matchEffect({
      onFailure: (failure) =>
        sayOnChange(
          `marking ${rec.site}/${rec.account} needs_person`,
          causeOf(failure)
        ),
      onSuccess: () =>
        sayOnChange(
          `marking ${rec.site}/${rec.account} needs_person`,
          undefined
        ),
    })
  );

/** Opens the account and asks the site whether it is signed in; renews from the vault if not. */
const checkOne = (registered: Site, rec: Account) =>
  Effect.gen(function* one() {
    const s = yield* settings.get;
    const turn = turnOf(registered, s);
    const sessions = yield* Sessions;
    const saved = yield* sessions.read(registered.id, rec.account);
    // Checked where it was signed in: a site whose origins sign in on their own is checked on the
    // first of them the session holds.
    const site = Option.match(saved, {
      onNone: () => registered,
      onSome: (kept) => atSignedIn(registered, kept),
    });
    const signedIn = Option.isNone(saved)
      ? false
      : yield* asAccount(
          site,
          rec,
          saved.value,
          (tab) => isSignedIn(tab, site, rec.account, turn),
          true
        );
    if (signedIn) {
      yield* markConnected(rec);
      return "connected" as const;
    }
    if (rec.login !== undefined) {
      yield* renew(site, rec, turn);
      return "connected" as const;
    }
    yield* needs(rec, Option.isNone(saved) ? "never_signed_in" : "signed_out");
    return "needs_person" as const;
  }).pipe(
    Effect.catchTag("NeedsPerson", (failure) =>
      needs(rec, failure.why, failure.fix, failure.check_status).pipe(
        Effect.as("needs_person" as const)
      )
    )
  );

export const checkLive = implement(check, ({ account, site: id }) =>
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
    yield* checkOne(site, base);
    const after = yield* findAccount(id, account);
    const sessions = yield* Sessions;
    const saved = yield* sessions.read(id, account);
    const until = saved.pipe(
      Option.flatMap((session) =>
        Option.fromUndefinedOr(freshUntil(site, session))
      )
    );
    const state = Option.match(after, {
      onNone: (): AccountState => ({
        account,
        site: id,
        state: "needs_person",
        why: "never_signed_in",
      }),
      onSome: publicState,
    });
    return Option.match(until, {
      onNone: () => state,
      // A token that claims to last past what a date can hold says nothing useful.
      onSome: (ms) =>
        Number.isFinite(ms) && ms < 8.64e15
          ? { ...state, fresh_until: new Date(ms).toISOString() }
          : state,
    });
  }).pipe(
    Effect.catchTags({
      BrowserFailed: (e) => Effect.fail(asUnavailable(id)(e)),
      StoreFailed: (e) => Effect.fail(asUnavailable(id)(e)),
    })
  )
);

/**
 * Undoes what a sign-in wrote before the gate refused it (its route was changed during the call,
 * so the site was never reached): the account record as it was, for an account that was not there
 * its place among the site's accounts, and a login only this sign-in bound.
 */
const putBack = (
  site: string,
  account: string,
  before: Option.Option<Account>,
  login: Login | undefined
) =>
  Effect.gen(function* undo() {
    yield* Option.match(before, {
      onNone: () =>
        removeAccount(site, account).pipe(
          Effect.andThen(noteAccount(site, account, false))
        ),
      onSome: saveAccount,
    }).pipe(Effect.ignore);
    const same = before.pipe(
      Option.flatMap((b) => Option.fromUndefinedOr(b.login)),
      Option.exists((h) => JSON.stringify(h) === JSON.stringify(login))
    );
    if (login !== undefined && !same) {
      yield* releaseLogin(site, account, login);
    }
  });

/** The person signs in in a visible tab; the call that started it has returned long before. */
const byPerson = (
  site: Site,
  rec: Account,
  opened: Deferred.Deferred<string, RouteUnavailable | "closed">,
  finished: SignInFinished
) => {
  const failed = (
    why: NonNullable<Account["why"]>,
    fix?: string,
    status?: number
  ) => needs(rec, why, fix, status, finished);
  return Effect.scoped(
    Effect.gen(function* person() {
      const s = yield* settings.get;
      const turn = turnOf(site, s);
      const pace = yield* Pace;
      const minutes = s.sign_in_minutes * 60_000;
      const tab = yield* openTab(site, rec.account, {
        ttlMs: minutes + 120_000,
        visible: true,
      });
      yield* Deferred.succeed(opened, tab.id);
      // Continue can be pressed from the account manager's page too, while the tab waits.
      yield* waitsForPerson(site.id, rec.account, tab.confirm);
      yield* pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs);
      // The sign-in page of the origin it is for, on that origin's provider where it has one.
      yield* tab.go(signInPage(site));
      const where =
        site.origins[0] === firstOrigin(site) ? "" : ` on ${site.origins[0]}`;
      const confirmed = yield* tab.handoff(
        `Sign in to ${site.name}${where} as the account "${rec.account}", then press Continue.`,
        minutes
      );
      // A late timeout ends its own tab. Announce the account as it is now, without
      // writing over the result that another tab already saved.
      const stillSigningIn = Effect.gen(function* checkWait() {
        const current = yield* findAccount(site.id, rec.account);
        if (Option.isNone(current)) {
          return false;
        }
        if (current.value.state === "signing_in") {
          return true;
        }
        yield* finished({
          account: rec.account,
          site: rec.site,
          state: "needs_person",
          why: "sign_in_incomplete",
        });
        yield* announceAccount(current.value);
        return false;
      });
      if (!confirmed && !(yield* stillSigningIn)) {
        return;
      }
      const checked = yield* (
        confirmed || (yield* tab.probe({}).pipe(Effect.isSuccess))
          ? isSignedIn(tab, site, rec.account, turn)
          : Effect.succeed(false)
      ).pipe(Effect.result);
      if (!confirmed && !(yield* stillSigningIn)) {
        return;
      }
      const ok = yield* Effect.fromResult(checked);
      if (!ok) {
        return yield* failed(confirmed ? "signed_out" : "sign_in_incomplete");
      }
      const sessions = yield* Sessions;
      // A site whose origins sign in on their own keeps the others' sessions beside this one.
      const stored = yield* sessions.read(site.id, rec.account);
      const before = Option.getOrElse(stored, () => empty);
      const base = signInBase(site, Option.getOrUndefined(stored), empty);
      const captured = yield* capture(
        tab,
        base,
        site,
        true,
        pace.turn(site.id, rec.account, turn.gapMs, turn.mostWaitMs)
      );
      if (!confirmed && !(yield* stillSigningIn)) {
        return;
      }
      const saved = signedInHere(site, base, captured);
      yield* saveSignIn(site, rec.account, before, saved);
      forgetTokens(site.id, rec.account);
      return yield* markConnected(rec, finished);
    })
  ).pipe(
    // Refused by the gate before the tab opened: the caller hears why and puts the record back.
    // After the tab opened the sign-in has started, and fails as any other would.
    Effect.catchTag("RouteUnavailable", (refused) =>
      Deferred.fail(opened, refused).pipe(
        Effect.flatMap((first) =>
          first ? Effect.void : failed("sign_in_unavailable")
        )
      )
    ),
    Effect.catchTag("NeedsPerson", (failure) =>
      failed(failure.why, failure.fix, failure.check_status)
    ),
    // Browser and store failures can carry private details. Only the code leaves this worker.
    Effect.catchTag("StoreFailed", (failure) =>
      failed(failure.code ?? "sign_in_unavailable")
    ),
    Effect.catch(() => failed("sign_in_unavailable")),
    Effect.ensuring(Deferred.fail(opened, "closed").pipe(Effect.ignore))
  );
};

export const signInLive = implement(
  signIn,
  ({ account, again, login, origin, site: id }) =>
    Effect.gen(function* handle() {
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
      const rec: Account = {
        ...withoutReason(
          Option.getOrElse(before, () => ({
            account,
            site: id,
            state: "signing_in" as const,
          }))
        ),
        ...(login === undefined ? {} : { login }),
        state: "signing_in",
      };
      yield* saveAccount(rec, before);
      const undo = (refused: RouteUnavailable) =>
        putBack(id, account, before, login).pipe(
          Effect.andThen(Effect.fail(refused))
        );
      if (rec.login !== undefined) {
        const fromVault = yield* renew(site, rec, turnOf(site, s)).pipe(
          // A session that cannot be kept leaves the account needing its person, with why.
          Effect.tapErrorTag("StoreFailed", (failure) =>
            needs(rec, failure.code ?? "sign_in_unavailable")
          ),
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
      const signInId = crypto.randomUUID();
      const finished = (yield* SignInResults).finish(signInId);
      yield* Effect.forkDetach(byPerson(site, rec, opened, finished));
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
        sign_in_id: signInId,
        how: `Open iii's Browser app: a private tab on ${site.name} waits for the person to sign in and press Continue on its banner, for up to ${s.sign_in_minutes} minutes.`,
        state: "signing_in" as const,
        tab,
      };
    }).pipe(
      Effect.catchTags({
        BrowserFailed: (e) => Effect.fail(asUnavailable(id)(e)),
        StoreFailed: (e) => Effect.fail(asUnavailable(id)(e)),
      })
    )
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
    if (Option.isSome(before) && before.value.login !== undefined) {
      yield* releaseLogin(site, account, before.value.login);
    }
    const had = yield* sessions
      .remove(site, account)
      .pipe(Effect.orElseSucceed(() => false));
    const rec = yield* removeAccount(site, account).pipe(
      Effect.orElseSucceed(() => false)
    );
    yield* (yield* SignInResults).forget(accountKey(site, account));
    return { forgotten: had || rec };
  })
);

/**
 * Each connected account whose last check is older than keep_alive_hours, opened and checked.
 * An account set to a route that is not available is never opened: it is skipped, as every call
 * for it would be refused, so the site never sees it from the engine's own network.
 */
export const sweepDue = Effect.gen(function* sweep() {
  const log = yield* EvlogLogger;
  const s = yield* settings.get;
  const nowMs = yield* Clock.currentTimeMillis;
  const due = (yield* allAccounts()).filter(
    (a) =>
      a.state === "connected" &&
      (a.checked_at === undefined ||
        nowMs - Date.parse(a.checked_at) > s.keep_alive_hours * 3_600_000)
  );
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
      Effect.catchTag("RouteUnavailable", () =>
        Effect.succeed("unroutable" as const)
      ),
      // Said once per change for each account, never swallowed: the keep-alive runs every hour.
      Effect.catch((error) =>
        sayOnChange(`checking ${rec.site}/${rec.account}`, causeOf(error)).pipe(
          Effect.as("unavailable" as const)
        )
      )
    );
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
  log.set({
    web: {
      checked: due.length - unroutable,
      needs_person: lapsed,
      unavailable,
      unroutable,
    },
  });
  return { checked: due.length - unroutable, unroutable };
});

/** The hourly job's id: a schedule, not a contract. */
export const KEEP_ALIVE = "web-sessions::keep-alive";

export const keepAlive = schedule(
  {
    cron: "17 * * * *",
    description:
      "Checks every connected web account whose last check is older than keep_alive_hours, renewing its session or marking it needs_person; an account whose route is not available is never opened.",
    id: KEEP_ALIVE,
  },
  () => sweepDue.pipe(Effect.asVoid, Effect.orDie)
);
