// Which account a call means and whether it may run: the site (its caller allowed to act on it),
// the account's record or the visitor's, where its browser runs, and its state as it changes.
// accounts.ts opens the tab signed in as it.
import { Clock, Effect, Option } from "effect";

import { BrowserFailed } from "./browser.ts";
import {
  NotAllowed,
  RouteUnavailable,
  SiteUnavailable,
  UnknownSite,
} from "./contracts.ts";
import type { NeedsPerson, Site, Why } from "./contracts.ts";
import { authorise } from "./owners.ts";
import { findAccount, findSite, listAccounts, saveAccount } from "./records.ts";
import type { Account } from "./records.ts";
import { optionalSaved } from "./saved.ts";
import { needsPerson } from "./session.ts";
import type { Settings } from "./settings.ts";
import type { Turn } from "./steps.ts";
import { Sessions } from "./store.ts";
import type { StoreFailed } from "./store.ts";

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
export const usable = (site: Site, rec: Account) =>
  rec.state === "needs_person"
    ? Effect.fail(needsPerson(site, rec.account, rec.why ?? "signed_out"))
    : Effect.void;

/** Where an account is set to run, in words. */
const setTo = (route: Settings["routes"][string] | undefined): string => {
  if (route === undefined) {
    return "the engine's own network";
  }
  return route.egress === undefined
    ? route.runs_on
    : `egress route ${route.egress}`;
};

/**
 * Fails when the account is set to run somewhere that is not available yet, or, with a required
 * egress route (the site's `require_egress`, or the call's), anywhere but that route. Asked at a
 * function's entry and again by gate.ts before every tab and request, so a setting changed during
 * a call still holds.
 */
export const routeOf = (
  site: Site,
  account: string,
  s: Settings,
  asked?: string
) => {
  const route = s.routes[`${site.id}/${account}`];
  const required = site.require_egress ?? asked;
  if (
    site.require_egress !== undefined &&
    asked !== undefined &&
    asked !== site.require_egress
  ) {
    return Effect.fail(
      new RouteUnavailable({
        reason: `the call requires egress route ${asked}, and the site requires ${site.require_egress}; nothing was sent`,
        route: setTo(route),
        site: site.id,
      })
    );
  }
  // A site or a caller that needs the account to leave by one route says so, and is refused here,
  // where the call is made, unless the account is set to exactly that route.
  if (
    required !== undefined &&
    !(route?.runs_on === "engine" && route.egress === required)
  ) {
    const set = setTo(route);
    return Effect.fail(
      new RouteUnavailable({
        reason: `${site.require_egress === undefined ? "the call" : "the site"} requires egress route ${required}, and the account is set to ${set}; nothing was sent`,
        route: set,
        site: site.id,
      })
    );
  }
  if (
    route === undefined ||
    (route.runs_on === "engine" && route.egress === undefined)
  ) {
    return Effect.void;
  }
  return Effect.fail(
    new RouteUnavailable({
      reason:
        route.runs_on === "engine"
          ? "an egress route per account needs a proxy per tab, which iii's browser worker does not have yet"
          : `iii's browser worker runs only on its own machine; a ${route.runs_on} browser needs the remote engine it does not have yet`,
      route:
        route.egress === undefined
          ? route.runs_on
          : `egress route ${route.egress}`,
      site: site.id,
    })
  );
};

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

/** The session to start from: the account's (NeedsPerson without one), or the visitor's, empty at first. */
export const sessionOf = (site: Site, rec: Account) =>
  rec.account === GUEST
    ? Effect.gen(function* visitor() {
        const sessions = yield* Sessions;
        return optionalSaved(yield* sessions.read(site.id, GUEST));
      })
    : savedOf(site, rec);

/**
 * Marks the account as needing its person, and passes the failure on. A payment waiting for
 * confirmation is about one order, not the account; a visitor has no account to mark.
 */
export const markNeeds = (site: Site, rec: Account) => (failure: NeedsPerson) =>
  failure.why === "payment_confirmation" || rec.account === GUEST
    ? Effect.fail(failure)
    : now.pipe(
        Effect.flatMap((checked_at) =>
          saveAccount({
            ...rec,
            checked_at,
            fix: failure.fix,
            state: "needs_person",
            why: failure.why,
          })
        ),
        Effect.ignore,
        Effect.andThen(Effect.fail(failure))
      );

export const markConnected = (rec: Account) =>
  now.pipe(
    Effect.flatMap((checked_at) => {
      const { fix: _fix, why: _why, ...rest } = rec;
      return saveAccount({ ...rest, checked_at, state: "connected" });
    })
  );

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
