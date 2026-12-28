// Which cookies of a sign-in from the person's own browser are the site's. Whoever sends them is
// not believed: a cookie counts only when its domain is one of the site's own hosts or lies above
// one, and is never a public suffix.
import { getPublicSuffix } from "tldts";

import type { BroughtCookie } from "./brought-contracts.ts";
import type { Cookie } from "./browser.ts";
import type { Site } from "./contracts.ts";
import { hostsOf } from "./rules.ts";
import { cookieKey } from "./saved.ts";

/**
 * Cookies a site's bot check gave to one browser on one address. Brought elsewhere they say nothing
 * for the person, and some checks take them for a stolen session.
 */
const OF_ONE_BROWSER =
  /^(?:__cf_bm|_abck|_px\w*|ak_bmsc|aws-waf-token|bm_\w+|cf_clearance|datadome|incap_ses_\w+|reese84|visid_incap_\w+)$/iu;

const bare = (domain: string) => domain.toLowerCase().replace(/^\.+/u, "");

/** Whether nobody owns this name alone: `co.uk`, or a host many people share such as `github.io`. */
const isPublic = (domain: string) =>
  getPublicSuffix(domain, { allowPrivateDomains: true }) === domain;

/** A name that promises to be one whole host's alone, whatever is said of its domain. */
const ofOneHost = (name: string) => /^__host-/iu.test(name);

/** Whether a cookie of this domain belongs to one of the hosts the site's description names. */
const belongsTo = (hosts: readonly string[], cookie: BroughtCookie) => {
  const domain = bare(cookie.domain);
  return cookie.host_only || ofOneHost(cookie.name)
    ? hosts.includes(domain)
    : !isPublic(domain) &&
        hosts.some((host) => host === domain || host.endsWith(`.${domain}`));
};

/**
 * What a cookie's name promises, which a copied command does not repeat: a browser takes `__Secure-`
 * and `__Host-` only as secure, and `__Host-` only for a whole host. It refuses all cookies set
 * together when one breaks it.
 */
const promised = (name: string): Pick<Cookie, "path" | "secure"> => {
  if (ofOneHost(name)) {
    return { path: "/", secure: true };
  }
  return /^__secure-/iu.test(name) ? { secure: true } : {};
};

const asSaved = ({
  domain,
  host_only: hostOnly,
  ...cookie
}: BroughtCookie): Cookie => ({
  ...cookie,
  ...promised(cookie.name),
  // The dot is how a saved session, and the browser that takes it, says who else gets it.
  domain:
    hostOnly || ofOneHost(cookie.name) ? bare(domain) : `.${bare(domain)}`,
});

/** The site's own hosts: the only ones whose cookies count. */
const hostsIn = (site: Site) =>
  hostsOf(site).map((origin) => new URL(origin).hostname);

/**
 * The hosts whose cookies are taken for this site; none where a header its API needs comes from the
 * page's storage, which no cookie carries.
 */
export const broughtHosts = (site: Site): readonly string[] =>
  (site.apis ?? []).some((api) =>
    (api.auth ?? []).some((auth) => "storage" in auth)
  )
    ? []
    : [...new Set(hostsIn(site))];

/** The site's own cookies among those brought, as a saved session keeps them, and how many are not. */
export const siteCookies = (
  site: Site,
  brought: readonly BroughtCookie[],
  nowMs: number
) => {
  const hosts = hostsIn(site);
  const own = new Map<string, Cookie>();
  for (const cookie of brought) {
    const isOver =
      cookie.expires !== undefined && cookie.expires * 1000 <= nowMs;
    if (
      belongsTo(hosts, cookie) &&
      !OF_ONE_BROWSER.test(cookie.name) &&
      !isOver
    ) {
      const saved = asSaved(cookie);
      own.set(cookieKey(saved), saved);
    }
  }
  return { ignored: brought.length - own.size, own: [...own.values()] };
};
