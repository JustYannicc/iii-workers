// A tab with an account's session in it: restored from the store before a run, read back
// after it, and checked for the pages that mean a person is needed.
import { Clock, Effect } from "effect";

import type { BrowserFailed, Cookie, Tab } from "./browser.ts";
import { NeedsPerson, NotAllowed } from "./contracts.ts";
import type { Site, TooFast, Why } from "./contracts.ts";
import { familyOf } from "./origin.ts";
import type { Pace } from "./pace.ts";
import { hostsOf } from "./rules.ts";
import { cookieKey } from "./saved.ts";
import type { Saved } from "./store.ts";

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

export const FIX: Record<Why, string> = {
  captcha:
    "the site shows a captcha: sign the account in again with web-sessions::accounts::sign-in and solve it in iii's Browser app",
  confirm_identity:
    "the site wants the person to confirm it is them: sign in again with web-sessions::accounts::sign-in and confirm in iii's Browser app",
  consent:
    "Review the site's consent request in the Browser app before continuing.",
  unexpected_redirect:
    "Open the site in the Browser app and check where it sent you before trying again.",
  payment_confirmation:
    "a payment waits for the person to confirm it (3-D Secure, an app on their phone); nothing more was done, and the service worker reads the order's state once they have",
  never_signed_in:
    "the account has never been signed in: web-sessions::accounts::sign-in, then finish in iii's Browser app",
  second_factor:
    "the site asks for a second factor: sign in again with web-sessions::accounts::sign-in and enter it in iii's Browser app",
  account_not_found:
    "Add this account on Connect's page, then finish signing in there.",
  sign_in_incomplete:
    "The wait ended or the tab closed. Sign in again and press Continue when you finish.",
  check_refused:
    "The site refused the sign-in check. Wait and try again later.",
  sign_in_unavailable:
    "This server could not check or save the sign-in. Try again, and ask the operator for help if it keeps happening.",
  sign_in_failed:
    "the sign-in did not leave the account signed in: sign in again with web-sessions::accounts::sign-in, and finish it in iii's Browser app (without a login, to type it yourself)",
  signed_out:
    "the site signed the account out: web-sessions::accounts::sign-in, then finish in iii's Browser app",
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

/** Fails with NeedsPerson when the page in the tab means a person is needed. */
export const inspect = (
  tab: Tab,
  site: Site,
  account: string,
  visitor = false
): Effect.Effect<void, NeedsPerson | NotAllowed | BrowserFailed> =>
  tab.probe(checksFor(site)).pipe(
    Effect.flatMap((seen): Effect.Effect<void, NeedsPerson | NotAllowed> => {
      // Off the site first: what another site shows says nothing about this account.
      if (!site.origins.includes(seen.origin)) {
        return Effect.fail(
          new NotAllowed({
            reason: `the page went to ${seen.origin}, which is not one of the site's origins; nothing more was done there`,
            site: site.id,
          })
        );
      }
      const what = classify(seen.matched);
      // A visitor is signed out by design: a sign-in form on the page is just part of it.
      if (visitor && (what === "fine" || what === "signed_out")) {
        return Effect.void;
      }
      const onSignIn =
        site.sign_in !== undefined &&
        seen.path === site.sign_in.path.replace(/\/\*\*$/u, "");
      if (what !== "fine") {
        return Effect.fail(needsPerson(site, account, what));
      }
      if (onSignIn && !seen.matched.includes("signed_in")) {
        return Effect.fail(needsPerson(site, account, "signed_out"));
      }
      return Effect.void;
    })
  );

// ── Restoring and saving ─────────────────────────────────────────────────────────────────────

const bare = (domain: string | undefined) => (domain ?? "").replace(/^\./u, "");
const visibleOn = (host: string) => (c: Cookie) => {
  const d = bare(c.domain);
  return d === host || host.endsWith(`.${d}`);
};
/** Whether a cookie's path applies to a page's path, as a browser decides it. */
const pathCovers = (cookiePath: string, pagePath: string) =>
  pagePath === cookiePath ||
  pagePath.startsWith(cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`);

/** Origins include their scheme, host and port; malformed stored keys are never trusted. */
const sameOrigin = (actual: string, expected: string): boolean => {
  try {
    return new URL(actual).origin === expected;
  } catch {
    return false;
  }
};

/** Puts the saved session into a fresh tab: cookies first, then each origin's two stores. */
export const restore = <E, R>(
  tab: Tab,
  saved: Saved,
  take: Effect.Effect<void, E, R>,
  site: string
) =>
  Effect.gen(function* put() {
    yield* tab.setCookies(saved.cookies);
    const session = saved.session_storage ?? {};
    const origins = new Set([
      ...Object.keys(saved.storage),
      ...Object.keys(session),
    ]);
    for (const origin of origins) {
      const local = saved.storage[origin] ?? {};
      const tabOnly = session[origin] ?? {};
      if (Object.keys(local).length + Object.keys(tabOnly).length === 0) {
        continue;
      }
      yield* take;
      yield* tab.go(`${origin}/`);
      const landed = yield* tab.probe({});
      if (!sameOrigin(landed.origin, origin)) {
        return yield* new NotAllowed({
          reason:
            "restoring the session stopped: the page went to another origin",
          site,
        });
      }
      // The write checks the origin again in the page itself: a page that moved on after the check
      // above gets nothing.
      const wroteLocal = yield* tab.setStorage("local", local, origin);
      const wroteSession = yield* tab.setStorage("session", tabOnly, origin);
      if (!wroteLocal || !wroteSession) {
        return yield* new NotAllowed({
          reason:
            "restoring the session stopped: the page went to another origin",
          site,
        });
      }
    }
  });

/** The cookies and both stores of the page the tab is on, merged into what was saved. */
const readHere = (tab: Tab, saved: Saved) =>
  Effect.gen(function* here() {
    const seen = yield* tab.probe({});
    const host = new URL(seen.origin).hostname;
    const current = yield* tab.cookies;
    // A cookie this page could not see (another host, or a path this page is not under) is
    // kept as it was saved: the tab's list is silent about it, not proof it is gone.
    const kept = saved.cookies.filter(
      (c) => !(visibleOn(host)(c) && pathCovers(c.path ?? "/", seen.path))
    );
    const merged = new Map<string, Cookie>();
    for (const c of [...kept, ...current]) {
      merged.set(cookieKey(c), c);
    }
    const local = yield* tab.storage("local");
    const tabOnly = yield* tab.storage("session");
    return {
      ...saved,
      cookies: [...merged.values()],
      session_storage: {
        ...saved.session_storage,
        [seen.origin]: { ...tabOnly },
      },
      storage: { ...saved.storage, [seen.origin]: { ...local } },
    } satisfies Saved;
  });

/**
 * The session as the tab holds it now. A tab reads only the cookies of its current page, so
 * normally the saved cookies of other hosts are kept as they were and those of this host
 * replaced. With `everywhere`, the tab also visits each of the site's other origins (such as
 * its sign-in provider) to read theirs: done after signing in and when checking, never per run.
 */
export const capture = (
  tab: Tab,
  saved: Saved,
  site: Site,
  everywhere = false,
  take: Effect.Effect<void, TooFast, Pace> = Effect.void
) =>
  Effect.gen(function* read() {
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    const seen = yield* tab.probe({});
    let next: Saved = site.origins.includes(seen.origin)
      ? yield* readHere(tab, saved)
      : saved;
    if (everywhere) {
      // A tab reads only the cookies its current page is sent, so each place a session keeps
      // cookies is visited: every origin, and every GET token endpoint, whose path-scoped
      // cookies (a sign-in provider's refresh cookie) no other page is sent. Only the origins of
      // this sign-in: another store that signs in on its own (`sign_in_at`) keeps its cookies.
      const places = [
        ...familyOf(site)
          .filter((o) => o !== seen.origin)
          .map((o) => `${o}/`),
        ...tokenPages(site),
      ];
      for (const place of places) {
        yield* take;
        yield* tab.go(place);
        const landed = yield* tab.probe({});
        if (site.origins.includes(landed.origin)) {
          next = yield* readHere(tab, next);
        }
      }
    }
    // A session signed in now is bound to the hosts the site names now; one already bound
    // keeps its hosts, whatever the description says later.
    return { ...next, hosts: next.hosts ?? [...hostsOf(site)], saved_at: now };
  });

/** The addresses of the site's GET token endpoints: where path-scoped session cookies are sent. */
const tokenPages = (site: Site): string[] =>
  (site.apis ?? []).flatMap((api) =>
    (api.auth ?? []).flatMap((auth) =>
      "token" in auth &&
      auth.token.method === "GET" &&
      familyOf(site).includes(auth.token.origin ?? api.origin)
        ? [new URL(auth.token.path, auth.token.origin ?? api.origin).href]
        : []
    )
  );
