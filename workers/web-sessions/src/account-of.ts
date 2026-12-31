// Which account a call means and whether it may run: the site (its caller allowed to act on it),
// the account's record or the visitor's, where its browser runs, and its state as it changes.
// accounts.ts opens the tab signed in as it.
import { Clock, Effect, Option } from "effect";

import { BrowserFailed } from "./browser.ts";
import { NotAllowed, SiteUnavailable, UnknownSite } from "./contracts.ts";
import type { NeedsPerson, Site, Why } from "./contracts.ts";
import { leaveFor } from "./egress.ts";
import type { RouteUse } from "./egress.ts";
import { endStill } from "./expiry.ts";
import { looksLeft } from "./looks-again.ts";
import { authorise } from "./owners.ts";
import {
  accountKey,
  activeSignIn,
  findAccount,
  findSite,
  listAccounts,
  sameAccount,
  saveAccount,
  withoutReason,
} from "./records.ts";
import type { Account, SignInFinished } from "./records.ts";
import { hostsKey, hostsOf } from "./rules.ts";
import { empty } from "./saved.ts";
import { withSessionLock } from "./session-lock.ts";
import { checkStatus, FIX, needsPerson } from "./session.ts";
import type { Settings } from "./settings.ts";
import type { Turn } from "./steps.ts";
import { Sessions } from "./store.ts";
import type { Saved, StoreFailed } from "./store.ts";
import { saysKept } from "./unconfirmed.ts";

export const turnOf = (site: Site, s: Settings): Turn => ({
  gapMs: Math.max(s.pace_ms, site.pace_ms ?? 0),
  mostWaitMs: s.most_wait_ms,
});

export const siteOf = (id: string) =>
  findSite(id).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new UnknownSite({ site: id })),
        onSome: Effect.succeed,
      })
    )
  );

/**
 * The site a call is about, once the calling worker may act on it: its owner, or for the
 * account functions also an account manager (connect).
 */
export const siteFor = (id: string, kind: "site" | "account") =>
  siteOf(id).pipe(Effect.tap(() => authorise(id, kind)));

/** The account record a call means: the named one, or the site's only one. */
export const recordOf = (site: Site, name: string | undefined) =>
  Effect.gen(function* which() {
    if (name !== undefined) {
      const found = yield* findAccount(site.id, name);
      if (Option.isNone(found)) {
        return yield* needsPerson(site, name, "never_signed_in");
      }
      return found.value;
    }
    const all = yield* listAccounts(site.id);
    const [only, ...more] = all;
    if (only === undefined) {
      return yield* needsPerson(site, "(none)", "never_signed_in");
    }
    if (more.length > 0) {
      return yield* new NotAllowed({
        reason: `name the account: ${all.map((a) => a.account).join(", ")}`,
        site: site.id,
      });
    }
    return only;
  });

/** Fails at once, without a browser, when the account is waiting for its person. */
export const usable = (
  site: Site,
  rec: Account
): Effect.Effect<void, SiteUnavailable | NeedsPerson> => {
  if (rec.state === "signing_in" || activeSignIn(rec)) {
    return Effect.fail(
      new SiteUnavailable({
        site: site.id,
        reason:
          "A sign-in is open for this account and not finished: the person finishes it in iii's Browser app, or starts again on Connections when no tab is open.",
      })
    );
  }
  return rec.state === "needs_person"
    ? Effect.fail(
        needsPerson(
          site,
          rec.account,
          rec.why ?? "signed_out",
          rec.check_status
        )
      )
    : Effect.void;
};

/**
 * How the account's traffic leaves, or RouteUnavailable when the route the person chose for it is
 * not available. Asked at a function's entry and again by gate.ts before every tab and request,
 * so a setting changed during a call still holds. A site or a call no longer chooses a route
 * (`require_egress` is accepted and ignored): where traffic leaves is the person's setting.
 */
export const routeOf = (
  site: Site,
  account: string,
  s: Settings,
  use?: RouteUse
) => leaveFor(site, account, s, use);

export const now = Clock.currentTimeMillis.pipe(
  Effect.map((ms) => new Date(ms).toISOString())
);

/** The visitor's pseudo-account: not a valid account name, so no real account can take it. */
export const GUEST = "_guest";

/** The account a call means, or the visitor's when it runs signed out; fails fast as `usable`. */
export const callerOf = (
  site: Site,
  account: string | undefined,
  guest: boolean | undefined
) => {
  if (guest !== true) {
    return recordOf(site, account).pipe(Effect.tap((rec) => usable(site, rec)));
  }
  return account === undefined
    ? Effect.succeed<Account>({
        account: GUEST,
        site: site.id,
        state: "connected",
      })
    : Effect.fail(
        new NotAllowed({
          reason: "a call is either signed out (guest) or as an account",
          site: site.id,
        })
      );
};

/**
 * A visitor's stored session while it is for exactly the hosts the site names. Any other one (from
 * a description that named more or fewer hosts, or kept before its hosts were) is nobody's sign-in
 * and nobody can renew it, so it is dropped, not sent: the visitor starts over.
 */
export const visitorsOwn = (site: Site, stored: Option.Option<Saved>) =>
  stored.pipe(
    Option.filter(
      (saved) =>
        saved.hosts !== undefined &&
        hostsKey(saved.hosts) === hostsKey(hostsOf(site))
    )
  );

/**
 * The session to start from: the account's (NeedsPerson without one), or the visitor's, empty at
 * first and for the hosts the site names now.
 */
export const sessionOf = (site: Site, rec: Account) =>
  rec.account === GUEST
    ? Effect.gen(function* visitor() {
        const sessions = yield* Sessions;
        const stored = yield* sessions.read(site.id, GUEST);
        return Option.getOrElse(visitorsOwn(site, stored), (): Saved => ({
          ...empty,
          hosts: [...hostsOf(site)],
        }));
      })
    : savedOf(site, rec);

/**
 * Marks the account as needing its person, and passes the failure on. A payment waiting for
 * confirmation is about one order, not the account; a visitor has no account to mark.
 */
export const markNeeds = (site: Site, rec: Account) => (failure: NeedsPerson) =>
  failure.why === "payment_confirmation" || rec.account === GUEST
    ? Effect.fail(failure)
    : Effect.gen(function* mark() {
        const current = yield* ownRecord(rec);
        if (Option.isNone(current)) {
          return;
        }
        // A call that had acted never tries a kept sign-in; the account still says it has one.
        const kept = yield* saysKept(site, rec.account, failure.why);
        const { fix, why } = kept
          ? { fix: FIX.not_confirmed, why: "not_confirmed" as const }
          : failure;
        const next: Account = {
          ...withoutReason(current.value),
          ...checkStatus(failure.check_status),
          checked_at: yield* now,
          fix,
          state: "needs_person",
          why,
        };
        const looks = yield* looksLeft(next);
        yield* saveAccount(next, current, undefined, looks);
      }).pipe(Effect.ignore, Effect.andThen(Effect.fail(failure)));

// What each account's last connect replaced, and with what: a call whose renewal connected its
// account again may still mark it, though the record the call read is no longer stored.
const reconnected = new Map<
  string,
  { from: Account; to: Account; rechecked: boolean }
>();

// A renewal can span a successful check of the same connected account. Only a check
// can bridge that gap for a save. A completed sign-in may also differ only in checked_at.
export const ownRecord = (rec: Account, use: "save" | "mark" = "mark") =>
  findAccount(rec.site, rec.account).pipe(
    Effect.map(
      Option.filter((current) => {
        if (sameAccount(current, rec)) {
          return true;
        }
        const last = reconnected.get(accountKey(rec.site, rec.account));
        return (
          last !== undefined &&
          (use === "mark" || last.rechecked) &&
          sameAccount(last.from, rec) &&
          sameAccount(last.to, current)
        );
      })
    )
  );

export const markConnected = (
  rec: Account,
  options: {
    check?: boolean;
    expected?: Account;
    finished?: SignInFinished | undefined;
    /** When its sign-in ends, for one that cannot renew itself. */
    endsAt?: string | undefined;
  } = {}
) =>
  Effect.gen(function* connect() {
    const plain: Account = {
      ...withoutReason(rec),
      checked_at: yield* now,
      state: "connected",
    };
    const next =
      options.endsAt === undefined
        ? plain
        : { ...plain, ends_at: options.endsAt };
    yield* saveAccount(
      next,
      Option.some(options.expected ?? rec),
      options.finished
    );
    reconnected.set(accountKey(rec.site, rec.account), {
      from: rec,
      to: next,
      rechecked: options.check === true && rec.state === "connected",
    });
  });

/** Takes back the end of a sign-in that a call has renewed after all. */
export const endPassed = (
  site: Site,
  rec: Account,
  stored: Option.Option<Saved>
) => {
  const renewed =
    rec.state === "connected" &&
    rec.ends_at !== undefined &&
    Option.exists(
      stored,
      (held) => endStill(site, held, rec.ends_at) === undefined
    );
  if (!renewed) {
    return Effect.void;
  }
  return ownRecord(rec).pipe(
    Effect.flatMap(
      Option.match({
        // A newer sign-in or check has the account now, and says its own end.
        onNone: () => Effect.void,
        onSome: (expected) => markConnected(rec, { check: true, expected }),
      })
    ),
    withSessionLock(rec.site, rec.account),
    // Swallowed on purpose: the call has its answer, and the next check says the same.
    Effect.ignore
  );
};

/** The saved session, or NeedsPerson when there is none. */
export const savedOf = (site: Site, rec: Account) =>
  Effect.gen(function* read() {
    const sessions = yield* Sessions;
    const saved = yield* sessions.read(site.id, rec.account);
    if (Option.isNone(saved)) {
      return yield* needsPerson(site, rec.account, "never_signed_in");
    }
    return saved.value;
  });

/** The failures of the browser and the store as the contract says them. */
export const asUnavailable =
  (site: string) => (failure: BrowserFailed | StoreFailed) =>
    new SiteUnavailable({
      reason:
        failure instanceof BrowserFailed
          ? failure.reason
          : `the session store: ${failure.reason}`,
      site,
    });

export const whyOf = (failure: NeedsPerson): Why => failure.why;
