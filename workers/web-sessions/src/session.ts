// A tab with an account's session in it: restored from the store before a run, read back
// after it, and checked for the pages that mean a person is needed.
import { Effect } from "effect";

import type { BrowserFailed, Tab } from "./browser.ts";
import { NeedsPerson, NotAllowed } from "./contracts.ts";
import type { Site, Why } from "./contracts.ts";
import { declaredPage } from "./rules.ts";
import type { Saved } from "./store.ts";

export { capture } from "./capture.ts";

/** Pages every site shares that mean a person is needed, beyond what a site declares. */
const COMMON = {
  captcha: [
    'iframe[src*="recaptcha"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="challenges.cloudflare.com"]',
    ".g-recaptcha",
    ".h-captcha",
    ".cf-turnstile",
  ],
  confirm_identity: [] as string[],
  second_factor: ['input[autocomplete="one-time-code"]'],
};

/** The checks a probe runs on a page of this site. */
export const checksFor = (site: Site): Record<string, readonly string[]> => ({
  captcha: [...COMMON.captcha, ...(site.trouble?.captcha ?? [])],
  confirm_identity: [
    ...COMMON.confirm_identity,
    ...(site.trouble?.confirm_identity ?? []),
  ],
  payment_confirmation: [...(site.trouble?.payment_confirmation ?? [])],
  second_factor: [
    ...COMMON.second_factor,
    ...(site.trouble?.second_factor ?? []),
    ...(site.sign_in?.code === undefined ? [] : [site.sign_in.code.css]),
  ],
  sign_in_form: site.sign_in === undefined ? [] : [site.sign_in.password],
  signed_in: "css" in site.signed_in ? [site.signed_in.css] : [],
});

export type Seen =
  | "fine"
  | Extract<
      Why,
      | "captcha"
      | "confirm_identity"
      | "second_factor"
      | "payment_confirmation"
      | "signed_out"
    >;

/** What a page means, most urgent first. */
export const classify = (matched: readonly string[]): Seen => {
  if (matched.includes("captcha")) {
    return "captcha";
  }
  if (matched.includes("second_factor")) {
    return "second_factor";
  }
  if (matched.includes("confirm_identity")) {
    return "confirm_identity";
  }
  if (matched.includes("payment_confirmation")) {
    return "payment_confirmation";
  }
  if (matched.includes("sign_in_form") && !matched.includes("signed_in")) {
    return "signed_out";
  }
  return "fine";
};

/**
 * What to do about each reason, in words a service worker hands on as they are. The person does it,
 * on Connections: whoever reads this may be an agent, which reaches no function here.
 */
export const FIX: Record<Why, string> = {
  captcha:
    "the site shows a security check: the person signs in again once on Connections and finishes the check in iii's Browser app; when it comes back, the site does not let this sign-in through in iii's browser for now, so do not ask them again, nor when they have just tried",
  confirm_identity:
    "the site wants the person to confirm it is them: they sign in again on Connections and confirm it in iii's Browser app",
  consent:
    "the site wants the person to agree to something or choose an account: they sign in again on Connections and answer it in iii's Browser app",
  unexpected_redirect:
    "the site sent the sign-in somewhere unexpected: the person opens the site in iii's Browser app and looks where it leads before trying again",
  payment_confirmation:
    "a payment waits for the person to confirm it (3-D Secure, an app on their phone); nothing more was done, and the service worker reads the order's state once they have",
  never_signed_in:
    "the account has never been signed in: the person signs in on Connections and finishes in iii's Browser app",
  second_factor:
    "the site asks for a second factor: the person signs in again on Connections and enters it in iii's Browser app",
  account_not_found:
    "Add this account on Connections, then finish signing in there.",
  sign_in_incomplete:
    "The wait ended or the tab closed. The person signs in again on Connections.",
  sign_in_interrupted: "The sign-in was interrupted. Start it again.",
  check_refused:
    "The site refused the sign-in check. Wait and try again later.",
  sign_in_unavailable:
    "This server could not check or save the sign-in. Try again, and ask the operator for help if it keeps happening.",
  not_confirmed:
    "The sign-in is kept but could not be confirmed. The person checks the account again on Connections, or signs in again there.",
  sign_in_failed:
    "the sign-in did not leave the account signed in: the person signs in again on Connections and types the login themselves in iii's Browser app",
  signed_out:
    "the site signed the account out: the person signs in again on Connections and finishes in iii's Browser app",
};

export const checkStatus = (status?: number) =>
  status === undefined ? {} : { check_status: status };

export const needsPerson = (
  site: Site,
  account: string,
  why: Why,
  status?: number
) =>
  new NeedsPerson({
    account,
    fix: FIX[why],
    site: site.id,
    why,
    ...checkStatus(status),
  });

/** Only a page on this site can tell us the account needs its person. A sign-in page
 * may be on a declared origin without being a page a service worker can open. */
export const inspectPage = (
  seen: {
    readonly origin: string;
    readonly path: string;
    readonly matched: readonly string[];
  },
  site: Site,
  account: string,
  visitor: boolean,
  requirePage: boolean
): Effect.Effect<void, NeedsPerson | NotAllowed> => {
  if (!site.origins.includes(seen.origin)) {
    return Effect.fail(
      new NotAllowed({
        reason: requirePage
          ? "the fragment left the site's origins"
          : `the page went to ${seen.origin}, which is not one of the site's origins; nothing more was done there`,
        site: site.id,
      })
    );
  }
  const what = classify(seen.matched);
  if (what !== "fine" && !(visitor && what === "signed_out")) {
    return Effect.fail(needsPerson(site, account, what));
  }
  const onSignIn =
    site.sign_in !== undefined &&
    seen.path === site.sign_in.path.replace(/\/\*\*$/u, "");
  if (!visitor && onSignIn && !seen.matched.includes("signed_in")) {
    return Effect.fail(needsPerson(site, account, "signed_out"));
  }
  if (requirePage && !declaredPage(site, seen)) {
    return Effect.fail(
      new NotAllowed({
        reason: "the fragment did not open on a declared page",
        site: site.id,
      })
    );
  }
  return Effect.void;
};

/** Fails with NeedsPerson when the page in the tab means a person is needed. */
export const inspect = (
  tab: Tab,
  site: Site,
  account: string,
  visitor = false,
  requirePage = false
): Effect.Effect<void, NeedsPerson | NotAllowed | BrowserFailed> =>
  tab
    .probe(checksFor(site))
    .pipe(
      Effect.flatMap((seen) =>
        inspectPage(seen, site, account, visitor, requirePage)
      )
    );

// ── Restoring and saving ─────────────────────────────────────────────────────────────────────

/** Origins include their scheme, host and port; malformed stored keys are never trusted. */
const sameOrigin = (actual: string, expected: string): boolean => {
  try {
    return new URL(actual).origin === expected;
  } catch {
    return false;
  }
};

// Opening the app before its token is in place can send the tab straight to sign-in.
// A missing or redirected robots.txt may leave the browser on an error page or another host.
const storagePage = (tab: Tab, origin: string) =>
  tab.go(`${origin}/robots.txt`).pipe(
    Effect.andThen(tab.probe({})),
    Effect.map((seen) => sameOrigin(seen.origin, origin)),
    Effect.catchTag("BrowserFailed", () => Effect.succeed(false))
  );

/** Puts the saved session into a fresh tab: cookies first, then each origin's two stores. */
export const restore = <E, R>(
  tab: Tab,
  saved: Saved,
  take: Effect.Effect<void, E, R>,
  site: Pick<Site, "id" | "origins">
) =>
  Effect.gen(function* put() {
    yield* tab.setCookies(saved.cookies);
    const session = saved.session_storage ?? {};
    const origins = new Set([
      ...Object.keys(saved.storage),
      ...Object.keys(session),
    ]);
    for (const origin of origins) {
      // An origin that is now API-only may still have storage in an older session.
      if (!site.origins.includes(origin)) {
        continue;
      }
      const local = saved.storage[origin] ?? {};
      const tabOnly = session[origin] ?? {};
      if (Object.keys(local).length + Object.keys(tabOnly).length === 0) {
        continue;
      }
      yield* take;
      if (!(yield* storagePage(tab, origin))) {
        yield* take;
        yield* tab.go(`${origin}/`);
        const landed = yield* tab.probe({});
        if (!sameOrigin(landed.origin, origin)) {
          return yield* new NotAllowed({
            reason:
              "restoring the session stopped: the page went to another origin",
            site: site.id,
          });
        }
      }
      // The write checks the origin again in the page itself: a page that moved on after the check
      // above gets nothing.
      const wroteLocal = yield* tab.setStorage("local", local, origin);
      const wroteSession = yield* tab.setStorage("session", tabOnly, origin);
      if (!wroteLocal || !wroteSession) {
        return yield* new NotAllowed({
          reason:
            "restoring the session stopped: the page went to another origin",
          site: site.id,
        });
      }
    }
  });
