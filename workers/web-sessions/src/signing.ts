// Telling whether a tab is signed in, and signing in from the vault where the person allowed it.
import { Clock, Effect, Option, Redacted, Schedule } from "effect";
import { totp } from "iii-effect-adapters/one-time-code";
import { resolveSecret } from "iii-effect-adapters/secrets";

import {
  busy,
  challenge,
  checkApp,
  isBusy,
  renewalWindow,
} from "./app-check.ts";
import { clickable } from "./browser.ts";
import type { Tab } from "./browser.ts";
import type { Login, Site } from "./contracts.ts";
import { providerOf, speaksFor } from "./origin.ts";
import { Pace } from "./pace.ts";
import { apiSignIn, ownPage } from "./rules.ts";
import { checksFor, classify, needsPerson } from "./session.ts";
import type { Turn } from "./steps.ts";
import { showsSignIn } from "./turned-away.ts";

// The site as a call sees it: its first origin is the call's own (origin.ts).

const home = (site: Site) => `${site.origins[0]}/`;
// Registration refuses a description whose own paths leave the site; this is the second lock.
const at = (site: Site, path: string) => ownPage(site, path) ?? home(site);

/**
 * Where the person signs in for the site's first origin: the sign-in form's page, on the origin's
 * sign-in provider when the site names one (`sign_in_at`); the origin's home without a form.
 */
export const signInPage = (site: Site) =>
  site.sign_in === undefined
    ? home(site)
    : (ownPage(site, site.sign_in.path, providerOf(site) ?? site.origins[0]) ??
      home(site));

const redirectReason = (site: Site, pathname: string) => {
  const paths =
    "endpoint" in site.signed_in ? site.signed_in.redirects : undefined;
  if (paths === undefined) {
    return;
  }
  const matches = (path: string) =>
    pathname === path || pathname.startsWith(`${path}/`);
  if (paths.login.some(matches)) {
    return "signed_out";
  }
  if (paths.consent.some(matches)) {
    return "consent";
  }
  return paths.challenge.some(matches) ? "confirm_identity" : undefined;
};

/** The result of visiting the declared page. Only its own origin and exact path can prove sign-in. */
const checkPage = (tab: Tab, site: Site, account: string, endpoint: string) =>
  Effect.gen(function* visit() {
    const destination = URL.parse(yield* tab.go(endpoint, "document"));
    const target = new URL(endpoint);
    if (
      destination?.origin !== target.origin ||
      !speaksFor(site, destination.origin)
    ) {
      return yield* needsPerson(site, account, "unexpected_redirect");
    }
    const seen = yield* tab.probe(checksFor(site), "document");
    if (
      seen.origin !== destination.origin ||
      seen.path !== destination.pathname
    ) {
      return yield* needsPerson(site, account, "unexpected_redirect");
    }
    // What the page asks for says the next step better than its status or where it is.
    const what = classify(seen.matched);
    if (
      what === "captcha" ||
      what === "second_factor" ||
      what === "confirm_identity"
    ) {
      return yield* needsPerson(site, account, what);
    }
    if (seen.status >= 400 && seen.status <= 999) {
      return yield* needsPerson(site, account, "check_refused", seen.status);
    }
    const reason = redirectReason(site, seen.path);
    if (reason === "signed_out") {
      return false;
    }
    if (reason !== undefined) {
      return yield* needsPerson(site, account, reason);
    }
    if (seen.path !== target.pathname) {
      return yield* needsPerson(site, account, "unexpected_redirect");
    }
    if (seen.matched.includes("sign_in_form")) {
      return false;
    }
    // Zero is the browser adapter's unknown status. The page itself still has to pass every check.
    if (seen.status !== 0 && (seen.status < 200 || seen.status >= 300)) {
      return yield* needsPerson(site, account, "sign_in_unavailable");
    }
    return true;
  });

/**
 * The answer for a page that does not show the account: nobody is signed in. An error page shows no
 * account whoever is, here or where the site sent the tab, so it only counts when it asks to sign in
 * all the same. Looked at once the wait for the account's element is over: a login button drawn
 * before that element must not end the wait.
 */
const nobodyOn = (tab: Tab, site: Site, status: number) =>
  "css" in site.signed_in && isBusy(status)
    ? showsSignIn(tab, site).pipe(
        Effect.flatMap((asks) =>
          asks ? Effect.succeed(false) : Effect.fail(busy(site, status))
        )
      )
    : Effect.succeed(false);

/**
 * Whether the tab is signed in, by the site's own test: an element on a page, or an endpoint
 * checked by navigation or a direct 2xx fetch. Fails with NeedsPerson when the page asks for one.
 */
export const isSignedIn = (
  tab: Tab,
  site: Site,
  account: string,
  turn: Turn,
  renewal = renewalWindow(site),
  person = false
) =>
  Effect.gen(function* probe() {
    const pace = yield* Pace;
    yield* pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    const take = pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    const api = apiSignIn(site);
    if (api !== undefined) {
      return yield* checkApp(
        tab,
        site,
        account,
        at(site, api.endpoint),
        take,
        renewal,
        person
      );
    }
    yield* tab.go(
      "css" in site.signed_in ? at(site, site.signed_in.path) : home(site)
    );
    const seen = yield* tab.probe(
      checksFor(site),
      "css" in site.signed_in ? "indicator" : undefined
    );
    // Off the site, nothing on the page says this account is signed in: an identity provider
    // still showing after a redirect can match the same selector. Nor does another of the site's
    // origins that signs in on its own, or a provider (`sign_in_at`): only the call's origin.
    if (!speaksFor(site, seen.origin)) {
      if (
        "endpoint" in site.signed_in &&
        site.signed_in.redirects !== undefined
      ) {
        return yield* needsPerson(site, account, "unexpected_redirect");
      }
      // A provider that wants a captcha or a code from the person has nobody signed in either.
      return challenge(seen) === undefined
        ? yield* nobodyOn(tab, site, seen.status)
        : false;
    }
    const why = challenge(seen);
    if (why !== undefined) {
      return yield* needsPerson(site, account, why);
    }
    if ("css" in site.signed_in) {
      return (
        seen.matched.includes("signed_in") ||
        (yield* nobodyOn(tab, site, seen.status))
      );
    }
    yield* take;
    return yield* checkPage(
      tab,
      site,
      account,
      at(site, site.signed_in.endpoint)
    );
  });

/** Types into a field as a person would: click it, select what it holds, type. */
export const fillCss = <E = never, R = never>(
  tab: Tab,
  css: string,
  value: string,
  guard: Effect.Effect<void, E, R> = Effect.void
) =>
  Effect.gen(function* fill() {
    const target = { css };
    const found = yield* clickable(tab, target).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail("absent" as const),
          onSome: Effect.succeed,
        })
      ),
      Effect.retry({
        schedule: Schedule.spaced(250),
        times: 20,
        while: (e) => e === "absent",
      }),
      Effect.map(Option.some),
      Effect.catchIf(
        (e) => e === "absent",
        () => Effect.succeed(Option.none())
      )
    );
    if (Option.isNone(found)) {
      return false;
    }
    // Checked again right before the keys go in: a redirect can land between finding the field
    // and typing into it.
    yield* guard;
    yield* tab.click(found.value);
    yield* tab.locate(target, true);
    yield* guard;
    yield* tab.type(value);
    return true;
  });

/**
 * Clicks a button of the form; false when it is not there. One that is disabled or covered, as a
 * form's can be for a moment after typing, is waited for as a field is.
 */
const click = <E, R>(tab: Tab, css: string, guard: Effect.Effect<void, E, R>) =>
  Effect.gen(function* press() {
    const found = yield* tab.locate({ css }, false).pipe(
      Effect.flatMap((seen) =>
        Option.exists(seen, (point) => point.blocked !== undefined)
          ? Effect.fail("blocked" as const)
          : Effect.succeed(seen)
      ),
      Effect.retry({
        schedule: Schedule.spaced(250),
        times: 20,
        while: (e) => e === "blocked",
      }),
      Effect.catchIf(
        (e) => e === "blocked",
        () => Effect.succeed(Option.none())
      )
    );
    if (Option.isNone(found)) {
      return false;
    }
    // As for a field: a redirect can land while it is waited for.
    yield* guard;
    yield* tab.click(found.value);
    return true;
  });

/**
 * Presses Enter for the code typed into `css`, while the site still shows that field: the page can
 * have moved on by itself while its button was waited for.
 */
const enterIn = (tab: Tab, site: Site, css: string) =>
  Effect.gen(function* enter() {
    const { origin } = yield* tab.probe({});
    const field = yield* tab.locate({ css }, true);
    if (site.origins.includes(origin) && Option.isSome(field)) {
      yield* tab.press("Enter");
    }
  });

/**
 * Signs in on the site's form with the login the vault keeps, a one-time code included when the
 * site asks and the vault has its seed. Fails with NeedsPerson when a person is needed after all.
 */
export const vaultSignIn = (
  tab: Tab,
  site: Site,
  account: string,
  login: Login,
  turn: Turn,
  renewal = renewalWindow(site)
) =>
  Effect.gen(function* signIn() {
    const form = site.sign_in;
    if (form === undefined) {
      return yield* needsPerson(site, account, "sign_in_failed");
    }
    const pace = yield* Pace;
    yield* pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    yield* tab.go(signInPage(site));
    const checks = checksFor(site);
    const first = classify((yield* tab.probe(checks)).matched);
    if (first !== "fine" && first !== "signed_out") {
      return yield* needsPerson(site, account, first);
    }

    // A login is typed only into the site's own pages: never where a redirect took the tab.
    const stayOnSite = tab
      .probe({})
      .pipe(
        Effect.flatMap((seen) =>
          site.origins.includes(seen.origin)
            ? Effect.void
            : Effect.fail(needsPerson(site, account, "sign_in_failed"))
        )
      );
    yield* stayOnSite;
    // A login is typed only into the site's own sign-in form: the user into a text field and the
    // password into a password field, each in a form that submits to one of the site's origins.
    // A description that names another field (a review box on the same host) types nothing.
    const intoForm = (css: string, password: boolean) =>
      tab.field(css).pipe(
        Effect.flatMap((found) => {
          const ok = Option.exists(found, (f) => {
            const kind = password
              ? f.type === "password"
              : ["", "text", "email", "tel"].includes(f.type);
            const to =
              f.submitsTo === undefined
                ? undefined
                : new URL(f.submitsTo).origin;
            return (
              f.tag === "INPUT" &&
              kind &&
              to !== undefined &&
              site.origins.includes(to)
            );
          });
          return ok
            ? Effect.void
            : Effect.fail(needsPerson(site, account, "sign_in_failed"));
        })
      );
    const username = yield* resolveSecret(login.username);
    const password = yield* resolveSecret(login.password);
    const userTyped = yield* fillCss(
      tab,
      form.username,
      Redacted.value(username),
      stayOnSite.pipe(Effect.andThen(intoForm(form.username, false)))
    );
    // A form that asks for the user first shows the password field on its next screen.
    if (userTyped && form.next !== undefined) {
      yield* click(tab, form.next, stayOnSite);
      yield* stayOnSite;
    }
    const typed =
      userTyped &&
      (yield* fillCss(
        tab,
        form.password,
        Redacted.value(password),
        stayOnSite.pipe(Effect.andThen(intoForm(form.password, true)))
      ));
    if (!typed || !(yield* click(tab, form.submit, stayOnSite))) {
      return yield* needsPerson(site, account, "sign_in_failed");
    }

    // Wait for the site to answer the form: a second factor, trouble, or no form any more.
    let codeSent = false;
    for (let i = 0; i < 60; i += 1) {
      yield* Effect.sleep(250);
      const seen = yield* tab.probe(checks);
      const what = classify(seen.matched);
      if (what === "second_factor") {
        if (
          codeSent ||
          login.one_time_code === undefined ||
          form.code === undefined
        ) {
          return yield* needsPerson(site, account, "second_factor");
        }
        yield* stayOnSite;
        const seed = yield* resolveSecret(login.one_time_code);
        const nowMs = yield* Clock.currentTimeMillis;
        // A seed that makes no code is the vault item's fault: the person, not a crash.
        const code = yield* Effect.try({
          catch: () => needsPerson(site, account, "sign_in_failed"),
          try: () => totp(Redacted.value(seed), nowMs),
        });
        yield* fillCss(tab, form.code.css, code, stayOnSite);
        if (
          form.code.submit === undefined ||
          !(yield* click(tab, form.code.submit, stayOnSite))
        ) {
          yield* enterIn(tab, site, form.code.css);
        }
        codeSent = true;
        continue;
      }
      if (what === "captcha" || what === "confirm_identity") {
        return yield* needsPerson(site, account, what);
      }
      if (!seen.matched.includes("sign_in_form")) {
        break;
      }
    }
    const ok = yield* isSignedIn(tab, site, account, turn, renewal).pipe(
      // The account was signed out before the login was typed. An error page after it is no missed
      // check: the hourly job would type the login again at each of them.
      Effect.catchTag("SiteUnavailable", (failure) =>
        "css" in site.signed_in ? Effect.succeed(false) : Effect.fail(failure)
      )
    );
    return yield* ok
      ? Effect.void
      : Effect.fail(needsPerson(site, account, "sign_in_failed"));
  });
