// Telling whether a tab is signed in, and signing in from the vault where the person allowed it.
import { Clock, Effect, Option, Redacted, Schedule } from "effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import type { Tab } from "./browser.ts";
import type { Login, Site } from "./contracts.ts";
import { providerOf, speaksFor } from "./origin.ts";
import { Pace } from "./pace.ts";
import { ownPage } from "./rules.ts";
import { checksFor, classify, needsPerson } from "./session.ts";
import type { Turn } from "./steps.ts";
import { totp } from "./totp.ts";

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

/** Never use the query, or repeat a destination the site supplied. */
const redirectedTo = (site: Site, destination: string) => {
  const paths =
    "endpoint" in site.signed_in ? site.signed_in.redirects : undefined;
  const url = URL.parse(destination, home(site));
  if (paths !== undefined && url !== null && speaksFor(site, url.origin)) {
    const matches = (path: string) =>
      url.pathname === path || url.pathname.startsWith(`${path}/`);
    if (paths.login.some(matches)) {
      return "signed_out";
    }
    if (paths.consent.some(matches)) {
      return "consent";
    }
    if (paths.challenge.some(matches)) {
      return "confirm_identity";
    }
  }
  return "unexpected_redirect";
};

/**
 * Whether the tab is signed in, by the site's own test: an element on a page, or an endpoint
 * that answers 2xx. Fails with NeedsPerson when the page asks for one.
 */
export const isSignedIn = (tab: Tab, site: Site, account: string, turn: Turn) =>
  Effect.gen(function* probe() {
    const pace = yield* Pace;
    yield* pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    yield* tab.go(
      "css" in site.signed_in ? at(site, site.signed_in.path) : home(site)
    );
    const seen = yield* tab.probe(checksFor(site));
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
      return false;
    }
    const what = classify(seen.matched);
    // A payment waiting on the page is about one order: the account is signed in all the same.
    if (
      what !== "fine" &&
      what !== "signed_out" &&
      what !== "payment_confirmation"
    ) {
      return yield* needsPerson(site, account, what);
    }
    if ("css" in site.signed_in) {
      return seen.matched.includes("signed_in");
    }
    yield* pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
    const answer = yield* tab.fetch(
      "GET",
      at(site, site.signed_in.endpoint),
      undefined
    );
    if (
      answer.redirected === true ||
      (answer.status >= 300 && answer.status < 400)
    ) {
      if (site.signed_in.redirects === undefined) {
        return false;
      }
      // A manual fetch hides Location. Navigate only to the declared endpoint,
      // without any request headers, and classify the final page. Never count it as a success.
      let destination = answer.location;
      if (destination === undefined) {
        yield* pace.turn(site.id, account, turn.gapMs, turn.mostWaitMs);
        destination = yield* tab
          .go(at(site, site.signed_in.endpoint))
          .pipe(
            Effect.catchTag("BrowserFailed", () =>
              Effect.fail(needsPerson(site, account, "unexpected_redirect"))
            )
          );
      }
      const why = redirectedTo(site, destination);
      if (why !== "signed_out") {
        return yield* needsPerson(site, account, why);
      }
      return false;
    }
    if (answer.status >= 200 && answer.status < 300) {
      return true;
    }
    if (site.signed_in.redirects !== undefined) {
      return yield* needsPerson(site, account, "sign_in_failed");
    }
    return false;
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
    const found = yield* tab.locate(target, false).pipe(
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

const click = (tab: Tab, css: string) =>
  tab.locate({ css }, false).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(false),
        onSome: (p) => tab.click(p).pipe(Effect.as(true)),
      })
    )
  );

/**
 * Signs in on the site's form with the login the vault keeps, a one-time code included when the
 * site asks and the vault has its seed. Fails with NeedsPerson when a person is needed after all.
 */
export const vaultSignIn = (
  tab: Tab,
  site: Site,
  account: string,
  login: Login,
  turn: Turn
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
      yield* click(tab, form.next);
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
    if (!typed || !(yield* click(tab, form.submit))) {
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
        // A seed that is not base32 is the vault item's fault: the person, not a crash.
        const code = yield* Effect.try({
          catch: () => needsPerson(site, account, "sign_in_failed"),
          try: () => totp(Redacted.value(seed), nowMs),
        });
        yield* fillCss(tab, form.code.css, code, stayOnSite);
        if (
          form.code.submit === undefined ||
          !(yield* click(tab, form.code.submit))
        ) {
          yield* tab.press("Enter");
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
    const ok = yield* isSignedIn(tab, site, account, turn);
    return yield* ok
      ? Effect.void
      : Effect.fail(needsPerson(site, account, "sign_in_failed"));
  });
