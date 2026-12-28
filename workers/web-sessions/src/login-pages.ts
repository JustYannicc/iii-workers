// The pages on a site's login hosts that are opened for their cookies alone, and what those say of
// a new sign-in: which cookies it left there, and whether the login host itself says it holds one.
// Without that the app works until its token ends and then nobody is signed in any more.
import { Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import type { Cookie, Tab } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { familyOf } from "./origin.ts";
import { hostsOf } from "./rules.ts";
import { bareDomain, cookieKey, visibleOn } from "./saved.ts";
import type { Saved } from "./store.ts";

/** What reading a sign-in's other places gave. */
export interface Visited {
  /** The session a check began with, to say which login cookies were renewed since. */
  readonly before?: Saved | undefined;
  readonly counts: readonly { readonly host: string; readonly count: number }[];
  /** Whether every login page asked says a login is held; undefined when none could tell. */
  readonly held?: boolean | undefined;
  readonly next: Saved;
  readonly unread: ReadonlySet<string>;
}

interface LoginPage {
  readonly cookiesOnly: true;
  readonly loginField: string | undefined;
  readonly url: URL;
}

export const cookiePages = (site: Site) => {
  const family = familyOf(site);
  return (site.apis ?? []).flatMap(
    ({ origin, cookie_path: path, login_field: loginField }): LoginPage[] =>
      path === undefined ||
      (site.origins.includes(origin) && !family.includes(origin))
        ? []
        : [{ cookiesOnly: true, loginField, url: new URL(path, origin) }]
  );
};

/**
 * What the login page in the tab answers about a login: its cookies are the ones just read, since
 * the request goes to the same address. Undefined when it does not say.
 */
export const saysHeld = (tab: Tab, url: URL, field: string) =>
  tab.fetch("GET", url.href, undefined).pipe(
    Effect.map(({ body, status }) =>
      status >= 200 && status < 300
        ? Schema.decodeUnknownOption(
            Schema.Struct({ [field]: Schema.Boolean })
          )(body).pipe(
            Option.map((said) => said[field]),
            Option.getOrUndefined
          )
        : undefined
    ),
    Effect.catchTag("BrowserFailed", () => Effect.succeed<undefined>(undefined))
  );

/** Words sites build the names and paths of login cookies from. */
const WORDS =
  "access|account|affinity|antiforgery|api|app|asp|aspnet|aspnetcore|auth|authentication|authorization|bearer|browser|cf|client|config|connect|cookie|cookies|core|csrf|device|domain|external|gateway|host|http|id|identity|idp|idsrv|jsession|jwt|key|keycloak|lang|language|lax|legacy|locale|login|logout|member|net|nonce|oauth|oidc|openid|php|refresh|remember|same|saml|secure|sess|session|sessions|sid|sig|sign|signature|signin|site|sso|state|status|store|strict|ticket|token|ua|user|useragent|web|xsrf|zitadel";

/**
 * A cookie's name or path as the event may say it: words known here or from the site's own
 * description, and `…` for anything else. A site can put a name, a number or a token there.
 */
const knownWords = (site: Site) => {
  const own = [
    site.id,
    ...hostsOf(site).map((origin) => new URL(origin).hostname),
    ...cookiePages(site).map(({ url }) => url.pathname),
  ].flatMap((text) => text.toLowerCase().match(/[a-z]+/gu) ?? []);
  // At most four words: a site picks these names, and an open end could be made to run for ever.
  const known = new RegExp(`^(?:${[WORDS, ...own].join("|")}){1,4}$`, "iu");
  return (text: string) =>
    text
      .split(/(?<mark>[._/-])/u)
      .map((part) => (/^[._/-]?$/u.test(part) || known.test(part) ? part : "…"))
      .join("");
};

const endOf = ({ expires }: Cookie) =>
  expires === undefined || expires === null || Math.abs(expires) >= 8.64e12
    ? "session"
    : new Date(expires * 1000).toISOString();

/** The cookies a session holds for the login hosts, never a value. */
const loginCookies = (site: Site, { cookies }: Saved, before?: Saved) => {
  const had = new Map(before?.cookies.map((c) => [cookieKey(c), c.value]));
  const hosts = cookiePages(site).map(({ url }) => visibleOn(url.hostname));
  const said = knownWords(site);
  return cookies
    .filter((cookie) => hosts.some((visible) => visible(cookie)))
    .map((cookie) => {
      const key = cookieKey(cookie);
      const named = {
        ends: endOf(cookie),
        host: bareDomain(cookie.domain),
        name: said(cookie.name),
        path: said(cookie.path ?? "/"),
      };
      // Only that it is another one, where there was one to compare: neither is said.
      return had.has(key)
        ? { ...named, renewed: had.get(key) !== cookie.value }
        : named;
    });
};

/** Which places could not be read, and what the login hosts gave: hosts, names, counts and ends. */
export const noteCapture = (
  site: Site,
  { before, counts, held, next, unread }: Visited
) =>
  Effect.gen(function* report() {
    const log = yield* Effect.serviceOption(EvlogLogger);
    if (Option.isNone(log)) {
      return;
    }
    const cookies = loginCookies(site, next, before);
    if (counts.length > 0) {
      log.value.set({ web: { cookie_counts: counts } });
    }
    if (cookies.length > 0) {
      log.value.set({ web: { login_cookies: cookies } });
    }
    if (held !== undefined) {
      log.value.set({ web: { login_held: held } });
    }
    if (unread.size > 0) {
      log.value.set({ web: { unread_origins: [...unread] } });
    }
  });
