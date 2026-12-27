// One API check, including the site's redirects and the time it needs to write a new header.
import { Clock, Effect, Schedule } from "effect";

import { apiOf } from "./auth.ts";
import type { Answer, CheckStorage, Probe, Tab } from "./browser.ts";
import { SiteUnavailable } from "./contracts.ts";
import type { Site, TooFast } from "./contracts.ts";
import { noteRenewedEarly } from "./expiry.ts";
import { apiSignIn, hostsOf } from "./rules.ts";
import { checksFor, classify, needsPerson } from "./session.ts";

const RETURN_MS = 20_000;
// An app can keep using a refused token or return before exchanging its login code.
// All API calls, all visits and the app snapshot share this much time on the site.
const RENEWAL_MS = 30_000;
const MAX_HOMES = 4;

const unavailable = (site: Site, reason: string) =>
  new SiteUnavailable({ site: site.id, reason });

const headers = (site: Site, origin: string) =>
  (apiOf(site, origin)?.auth ?? []).flatMap((auth) =>
    "storage" in auth && auth.origin === origin ? [auth] : []
  );

/** Charge only time on the site. The account waits for its turn between timed operations. */
const siteTime = (site: Site, limitMs: number) => {
  let remaining = limitMs;
  const expired = () =>
    Effect.fail(
      unavailable(
        site,
        "the sign-in did not come back in time; nothing was changed"
      )
    );
  return <A, E, R>(work: Effect.Effect<A, E, R>) =>
    Effect.gen(function* bounded() {
      if (remaining <= 0) {
        return yield* expired();
      }
      const start = yield* Clock.monotonicTimeNanos;
      const value = yield* work.pipe(
        Effect.timeoutOrElse({ duration: remaining, orElse: expired })
      );
      remaining -=
        Number((yield* Clock.monotonicTimeNanos) - start) / 1_000_000;
      return value;
    });
};

/**
 * A single check owns this budget. Only a site with both declarations may clear a key. `soon` says
 * that the saved credential is about to run out: a check that finds it working then renews it.
 */
export const renewalWindow = (site: Site, soon = false) => {
  const [origin] = site.origins;
  if (origin === undefined || apiSignIn(site)?.signed_out === undefined) {
    return;
  }
  const keys = headers(site, origin);
  if (keys.length === 0) {
    return;
  }
  let homes = 0;
  const open = (tab: Tab) =>
    Effect.gen(function* openHome() {
      if (homes >= MAX_HOMES) {
        return yield* unavailable(
          site,
          "the app did not settle after four visits"
        );
      }
      homes += 1;
      return yield* tab.go(`${origin}/`);
    });
  return {
    /** A renewal before the end, and whether it failed: then the tab holds less than was saved. */
    early: { due: soon, failed: false },
    keys,
    open,
    /** Whether the check took the app's key away: the page may show a visitor for that alone. */
    took: { key: false },
    within: siteTime(site, RENEWAL_MS),
  };
};
export type RenewalWindow = ReturnType<typeof renewalWindow>;

export const challenge = (seen: Probe) => {
  const what = classify(seen.matched);
  return what === "captcha" ||
    what === "second_factor" ||
    what === "confirm_identity"
    ? what
    : undefined;
};

type Take = Effect.Effect<void, TooFast>;

/** Only the app origin may make the call. Any declared host can display a login choice. */
const visit = (
  tab: Tab,
  site: Site,
  account: string,
  take: Take,
  within: ReturnType<typeof siteTime>,
  ready: CheckStorage | undefined
) =>
  Effect.gen(function* watchVisit() {
    const hosts = hostsOf(site);
    const checks = checksFor(site);
    const marker = apiSignIn(site)?.signed_out;
    if (marker !== undefined) {
      checks.signed_out = [marker];
    }
    let paced = false;
    let seenAway = false;
    let login: { origin: string; since: bigint } | undefined;
    const sample = Effect.gen(function* sample() {
      // A failed or unfinished look cannot confirm where the tab was at the deadline.
      seenAway = false;
      const seen = yield* tab.probe(checks);
      if (seen.origin === "null" || seen.origin === "") {
        login = undefined;
        return "waiting";
      }
      seenAway = seen.origin !== site.origins[0];
      if (!hosts.includes(seen.origin)) {
        return "outside";
      }
      const why = challenge(seen);
      if (why !== undefined) {
        return yield* needsPerson(site, account, why);
      }
      if (seen.matched.includes("signed_out")) {
        const now = yield* Clock.monotonicTimeNanos;
        if (login?.origin !== seen.origin) {
          login = { origin: seen.origin, since: now };
        }
        return now - login.since >= 1_000_000_000n ? "login" : "waiting";
      }
      login = undefined;
      if (seen.origin !== site.origins[0]) {
        return "waiting";
      }
      if (!paced) {
        return "turn";
      }
      if (ready !== undefined && !(yield* tab.hasCheckStorage(ready))) {
        return "waiting";
      }
      return "back";
    }).pipe(
      // A script can be cut off as the tab leaves one document for another.
      Effect.catchTag("BrowserFailed", () => {
        login = undefined;
        return Effect.succeed("waiting" as const);
      })
    );
    const wait = sample.pipe(
      Effect.repeat({
        schedule: Schedule.spaced(250),
        while: (state) => state === "waiting",
      })
    );
    const look = within(wait).pipe(
      Effect.catchTag("SiteUnavailable", (failure) =>
        marker === undefined && seenAway
          ? Effect.succeed("outside" as const)
          : Effect.fail(failure)
      )
    );
    const initial = yield* look;
    if (initial !== "turn") {
      return initial;
    }
    yield* take;
    paced = true;
    // Look again after the gap. A script may have sent the app away in the meantime.
    return yield* look;
  });

/** The site cannot answer now, which says nothing of who is signed in. */
export const isBusy = (status: number) => status === 429 || status >= 500;

/** A check that met such an answer: a missed one, which leaves the account as it was. */
export const busy = (site: Site, status: number) =>
  unavailable(
    site,
    `the site answered ${status} to the sign-in check; nothing was changed`
  );

const temporary = (answer: Answer) =>
  answer.redirected !== true && (answer.status === 0 || isBusy(answer.status));

const verdict = (
  site: Site,
  account: string,
  answer: Answer,
  renewing: boolean
) => {
  if (!temporary(answer)) {
    return Effect.succeed(
      answer.redirected !== true && answer.status >= 200 && answer.status < 300
    );
  }
  if (renewing) {
    return Effect.fail(
      answer.status === 0
        ? unavailable(
            site,
            "the sign-in check got no reply; nothing was changed"
          )
        : busy(site, answer.status)
    );
  }
  return Effect.fail(
    answer.status === 0
      ? needsPerson(site, account, "sign_in_unavailable")
      : needsPerson(site, account, "check_refused", answer.status)
  );
};

export const checkApp = (
  tab: Tab,
  site: Site,
  account: string,
  target: string,
  take: Take,
  renewal: RenewalWindow,
  person: boolean
) => {
  const within = renewal?.within ?? siteTime(site, RETURN_MS);
  const open = () =>
    renewal === undefined
      ? tab.go(`${site.origins[0]}/`)
      : within(renewal.open(tab));
  const marker = apiSignIn(site)?.signed_out;
  const trip = visit(tab, site, account, take, within, renewal?.keys);
  const back = Effect.gen(function* trips() {
    let result = yield* trip;
    if (result === "login") {
      // A failed session lookup can show the very same choice. Confirm on a new visit.
      yield* take;
      yield* open();
      result = yield* trip;
    }
    if (result === "outside" && marker !== undefined) {
      return yield* unavailable(site, "the sign-in left the site's hosts");
    }
    return result === "back";
  });
  const checkAuth = renewal?.keys ?? headers(site, new URL(target).origin);
  const request = tab
    .fetch(
      "GET",
      target,
      undefined,
      checkAuth.length === 0 ? undefined : { checkAuth }
    )
    .pipe(
      // Without a renewal a routine check has no second look, and a lost browser says nothing.
      Effect.catchTag("BrowserFailed", (failure) =>
        renewal === undefined && !person
          ? Effect.fail(failure)
          : Effect.succeed<Answer>({ status: 0, body: null })
      )
    );
  const check = renewal === undefined && !person ? request : within(request);
  // A routine check retries a missing reply only when navigation interrupted it.
  const away = tab.probe({}).pipe(
    Effect.map((seen) => seen.origin !== site.origins[0]),
    // The same navigation can cut this look off too.
    Effect.catchTag("BrowserFailed", () => Effect.succeed(true))
  );
  const replace = (window: NonNullable<RenewalWindow>, answer: Answer) =>
    Effect.gen(function* replaceRefused() {
      const clear = Effect.suspend(() => {
        const had = window.took.key;
        // Until the tab says otherwise: it can remove the key and its answer be lost.
        window.took.key = true;
        return window.within(
          tab.removeCheckStorage(window.keys, answer.checkDigest).pipe(
            Effect.tap((removed) =>
              Effect.sync(() => {
                window.took.key = had || removed === true;
              })
            ),
            Effect.catchTag("BrowserFailed", () => Effect.succeed(false))
          )
        );
      });
      const first = yield* clear;
      if (first === "changed") {
        return yield* back;
      }
      if (!first) {
        if (!(yield* back)) {
          return false;
        }
        const cleared = yield* clear;
        if (cleared === false) {
          return yield* unavailable(
            site,
            "the app moved after refusing the credential"
          );
        }
        if (cleared === "changed") {
          return true;
        }
      }
      yield* take;
      yield* open();
      return yield* back;
    });
  // The saved credential works, so whatever goes wrong here changes nothing: it stays saved, and
  // the next check tries again. Only once it is refused can a site say that the account is over.
  const renewEarly = (window: NonNullable<RenewalWindow>) =>
    Effect.gen(function* beforeTheEnd() {
      window.early.failed = true;
      window.took.key = true;
      const removed = yield* window.within(tab.removeCheckStorage(window.keys));
      if (removed !== true) {
        return;
      }
      yield* take;
      yield* open();
      if (yield* back) {
        window.early.failed = !(yield* verdict(
          site,
          account,
          yield* check,
          true
        ));
      }
    }).pipe(
      Effect.ignore,
      Effect.andThen(
        Effect.suspend(() => noteRenewedEarly(!window.early.failed))
      )
    );
  return Effect.gen(function* checkSession() {
    yield* open();
    if (!(yield* back)) {
      return false;
    }
    let answer = yield* check;
    if (
      temporary(answer) &&
      (person ||
        (renewal !== undefined && answer.status === 0 && (yield* within(away))))
    ) {
      if (!(yield* back)) {
        return false;
      }
      answer = yield* check;
    }
    const accepted = yield* verdict(
      site,
      account,
      answer,
      renewal !== undefined
    );
    if (accepted && renewal?.early.due === true) {
      yield* renewEarly(renewal);
    }
    if (accepted || renewal === undefined) {
      return accepted;
    }
    if (!(yield* replace(renewal, answer))) {
      return false;
    }
    if (!(yield* verdict(site, account, yield* check, true))) {
      return yield* unavailable(
        site,
        "the app refused the new credential; nothing was changed"
      );
    }
    return true;
  });
};
